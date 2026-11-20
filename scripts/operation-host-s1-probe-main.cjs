const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { mkdtempSync, mkdirSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { app, utilityProcess } = require('electron')

const scratch = mkdtempSync(join(tmpdir(), 'mcu-operation-host-s1-'))
app.setPath('userData', scratch)
const hostEntry = require.resolve('@agent-desktop/operation-host/process')
const dbPath = join(app.getPath('userData'), 'mcu', 'operations.sqlite')
mkdirSync(join(app.getPath('userData'), 'mcu'), { recursive: true })
let requestSeq = 0

function startHost(databasePath = dbPath) {
  return utilityProcess.fork(hostEntry, [], {
    env: { ...process.env, MCU_OPERATION_DB_PATH: databasePath },
    serviceName: 'mcu-operation-host-s1-probe',
    stdio: 'pipe',
  })
}

function waitForReady(child, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => finish(new Error('operation Host ready timeout')), timeoutMs)
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('exit', onExit)
      if (error) reject(error)
      else resolve(value)
    }
    const onMessage = frame => {
      if (frame && frame.type === 'ready') finish(null, frame)
    }
    const onExit = code => finish(new Error(`operation Host exited before ready: ${code}`))
    child.on('message', onMessage)
    child.on('exit', onExit)
  })
}

function request(child, method, fields = {}) {
  const id = `probe-${++requestSeq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`request timed out: ${method}`)), 5000)
    const finish = (error, value) => {
      clearTimeout(timer)
      child.off('message', onMessage)
      if (error) reject(error)
      else resolve(value)
    }
    const onMessage = frame => {
      if (!frame || frame.id !== id) return
      if (frame.ok) finish(null, frame.result)
      else finish(new Error(frame.error || `request failed: ${method}`))
    }
    child.on('message', onMessage)
    child.postMessage({ id, method, ...fields })
  })
}

function waitForExit(child, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.off('exit', onExit); reject(new Error('operation Host exit timeout')) }, timeoutMs)
    const onExit = code => { clearTimeout(timer); resolve(code) }
    child.once('exit', onExit)
  })
}

async function run() {
  await app.whenReady()
  const firstHost = startHost()
  await waitForReady(firstHost)
  console.log('S1_STAGE first-host-ready', firstHost.pid)
  const submitted = await request(firstHost, 'submitOperation', {
    input: { projectId: 's1-project', sessionId: 's1-session', requestId: 's1-request' },
  })
  const operationId = submitted.operationId
  await request(firstHost, 'appendLog', { operationId, text: 'committed-before-host-interruption' })
  const firstExit = waitForExit(firstHost)
  firstHost.kill()
  console.log('S1_STAGE first-host-killed')
  await firstExit
  console.log('S1_STAGE first-host-exited')

  const recoveredHost = startHost()
  await waitForReady(recoveredHost)
  console.log('S1_STAGE recovered-host-ready', recoveredHost.pid)
  const recovered = await request(recoveredHost, 'getOperation', { operationId, afterLogSeq: 0, limit: 10 })
  assert.equal(recovered.operation.operationId, operationId)
  // 重启后等待项按守卫取消，生命周期用 DD-06 八态。
  assert.equal(recovered.operation.lifecycle, 'cancelled')
  assert.deepEqual(recovered.logs.map(row => row.text), ['committed-before-host-interruption'])
  const recoveredExit = waitForExit(recoveredHost)
  await request(recoveredHost, 'shutdown')
  await recoveredExit
  console.log('S1_STAGE recovered-host-stopped')

  const failedMigrationPath = join(app.getPath('userData'), 'mcu', 'migration-failure.sqlite')
  const legacy = new DatabaseSync(failedMigrationPath)
  legacy.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE operations (
      operation_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_id TEXT NOT NULL,
      request_id TEXT NOT NULL, status TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, revision INTEGER NOT NULL, release_evidence TEXT, result_json TEXT,
      UNIQUE(project_id, session_id, request_id)
    );
    CREATE TABLE operation_logs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id TEXT NOT NULL REFERENCES operations(operation_id) ON DELETE CASCADE,
      text TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX operation_logs_by_operation_seq ON operation_logs(operation_id, seq);
    INSERT INTO operations(operation_id, project_id, session_id, request_id, status, created_at, updated_at, revision)
      VALUES ('legacy-op', 'legacy-project', 'legacy-session', 'legacy-request', 'success', 't0', 't0', 1);
    INSERT INTO operation_logs(operation_id, text, created_at) VALUES ('legacy-op', 'legacy-log', 't0');
    CREATE TABLE project_locks (migration_conflict INTEGER);
    PRAGMA user_version = 1;
  `)
  legacy.close()

  const failedHost = startHost(failedMigrationPath)
  const failedHostExitWait = waitForExit(failedHost)
  const failedHostExit = await failedHostExitWait
  console.log('S1_STAGE migration-failed', failedHostExit)
  assert.notEqual(failedHostExit, 0, 'conflicting migration must fail closed')
  const afterFailure = new DatabaseSync(failedMigrationPath)
  assert.equal(afterFailure.prepare('PRAGMA user_version').get().user_version, 1)
  assert.equal(afterFailure.prepare('SELECT operation_id FROM operations WHERE operation_id = ?').get('legacy-op').operation_id, 'legacy-op')
  assert.equal(afterFailure.prepare('SELECT text FROM operation_logs WHERE operation_id = ?').get('legacy-op').text, 'legacy-log')
  afterFailure.exec('DROP TABLE project_locks')
  afterFailure.close()

  const recoveredMigrationHost = startHost(failedMigrationPath)
  await waitForReady(recoveredMigrationHost)
  const migrated = await request(recoveredMigrationHost, 'getOperation', { operationId: 'legacy-op', afterLogSeq: 0, limit: 10 })
  // 迁移前的终态保留为 legacy 记录：生命周期映射为 ended，但不伪造 DD-06 结果。
  assert.equal(migrated.operation.lifecycle, 'ended')
  assert.equal(migrated.results.length, 0)
  assert.deepEqual(migrated.logs.map(row => row.text), ['legacy-log'])
  const migratedHostExit = waitForExit(recoveredMigrationHost)
  await request(recoveredMigrationHost, 'shutdown')
  await migratedHostExit

  const db = new DatabaseSync(dbPath)
  const journalMode = db.prepare('PRAGMA journal_mode').get().journal_mode
  db.close()
  assert.equal(journalMode, 'wal')
  const versionDb = new DatabaseSync(':memory:')
  const sqliteVersion = versionDb.prepare('SELECT sqlite_version() AS version').get().version
  versionDb.close()
  console.log(JSON.stringify({ status: 'pass', electron: process.versions.electron, node: process.versions.node,
    sqlite: sqliteVersion,
    userData: app.getPath('userData'), journalMode, operationId,
    recoveredLifecycle: recovered.operation.lifecycle, recoveredLogCount: recovered.logs.length,
    failedMigrationPreservedVersion: 1, failedMigrationPreservedLog: true,
    migrationRetryLifecycle: migrated.operation.lifecycle }, null, 2))
}

function cleanup() {
  try { rmSync(scratch, { recursive: true, force: true }) } catch {}
}

run().then(() => { cleanup(); app.quit() }).catch(error => {
  console.error('OPERATION_HOST_S1_FAILED', error instanceof Error ? error.stack : String(error))
  cleanup()
  app.exit(1)
})

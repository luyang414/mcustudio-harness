#!/usr/bin/env node
/**
 * 打包厂商桌面资源：独立工程模板归档、器件知识包归档、目录条目和发布前 plan/create/verify 回执。
 *
 * 前置：先运行 `pnpm knowledge:build -- --series <domain/vendor/series>`，确保 build/knowledge-skills/<skill_id>/ 已生成。
 * 用法：node tools/build/pack-studio-assets.mjs --series <domain/vendor/series> [--skill-dir <dir>] [--out <dir>] [--format 7z|zip]
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, cpSync, copyFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { DEFAULT_ARCHIVE_FORMAT, ARCHIVE_FORMATS, writeStudioArchive } from './lib/studio-archive.mjs'
import { contentFingerprint, listFiles, sha256Bytes, sha256File } from './lib/studio-assets.mjs'
import { verifyProductionReview } from './lib/production-review.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const { values } = parseArgs({ options: {
  series: { type: 'string' },
  'skill-dir': { type: 'string' },
  'review-run': { type: 'string' },
  'review-confirmation': { type: 'string' },
  out: { type: 'string' },
  format: { type: 'string', default: DEFAULT_ARCHIVE_FORMAT },
} })
const archiveFormat = values.format
if (!ARCHIVE_FORMATS.has(archiveFormat)) throw new Error('--format 仅支持 7z 和 zip')
const vendorJson = JSON.parse(readFileSync(join(repoRoot, 'vendor.json'), 'utf8'))
if (vendorJson.format !== 'mcu-vendor-workspace/1' || typeof vendorJson.vendor !== 'string' || typeof vendorJson.name !== 'string') {
  throw new Error('vendor.json 格式无效')
}
let series = values.series
if (series === undefined) {
  const vendorRoot = join(repoRoot, 'knowledge', 'mcu', vendorJson.vendor)
  const candidates = existsSync(vendorRoot)
    ? readdirSync(vendorRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()
      && existsSync(join(vendorRoot, entry.name, 'module.json'))).map(entry => entry.name)
    : []
  if (candidates.length !== 1) throw new Error('--series 是必填参数（仅在厂商仓只有一个系列时可省略）')
  series = `mcu/${vendorJson.vendor}/${candidates[0]}`
}
const moduleRoot = resolve(repoRoot, 'knowledge', series)
const moduleJson = JSON.parse(readFileSync(join(moduleRoot, 'module.json'), 'utf8'))
if (vendorJson.vendor !== moduleJson.vendor) throw new Error('vendor.json 与 module.json 的厂商身份不一致')
const outputDir = resolve(values.out ?? join(repoRoot, 'build', 'release', `${vendorJson.vendor}-studio-assets`))
const skillId = moduleJson.skill.skill_id
const version = moduleJson.skill.version
const skillDir = resolve(values['skill-dir'] ?? join(repoRoot, 'build', 'knowledge-skills', skillId))
verifyProductionReview({
  series, module: moduleJson, moduleRoot, skillDir,
  runDir: values['review-run'], confirmation: values['review-confirmation']
})
const dataManifest = JSON.parse(readFileSync(join(moduleRoot, 'data', 'manifest.json'), 'utf8'))
if (dataManifest.version !== version) throw new Error(`module version ${version} does not match data manifest ${dataManifest.version}`)
if (!existsSync(join(skillDir, 'manifest.json'))) throw new Error(`missing built skill: ${skillDir}`)
const skillManifest = JSON.parse(readFileSync(join(skillDir, 'manifest.json'), 'utf8'))
if (skillManifest.skill_id !== skillId || skillManifest.version !== version || skillManifest.package_id !== dataManifest.id) {
  throw new Error(`built knowledge pack must match ${skillId}@${version} (${dataManifest.id})`)
}
const sourcesManifestPath = join(skillDir, 'references', 'sources', 'manifest.json')
const sourcesManifest = JSON.parse(readFileSync(sourcesManifestPath, 'utf8'))
if (sourcesManifest.contents === undefined) throw new Error('built knowledge pack has no references/sources/manifest.json contents')

const templateSource = join(repoRoot, 'vendors', moduleJson.vendor, 'project-generate')
const templateConfig = JSON.parse(readFileSync(join(templateSource, 'template.json'), 'utf8'))
const supports = templateConfig.supports ?? []
const support = supports.find(entry => entry.series === moduleJson.series)
if (support === undefined) throw new Error(`template config has no supports entry for ${moduleJson.series}`)
const additionalSupports = supports.filter(entry => entry !== support)
const builtSkillsRoot = join(repoRoot, 'build', 'knowledge-skills')
const builtSeries = new Map([[moduleJson.series, { directory: skillDir, manifest: skillManifest, contents: sourcesManifest.contents }]])

for (const entry of supports) {
  if (builtSeries.has(entry.series)) continue
  const candidates = readdirSync(builtSkillsRoot, { withFileTypes: true }).filter(dir => dir.isDirectory()).flatMap(dir => {
    const directory = join(builtSkillsRoot, dir.name)
    const manifestPath = join(directory, 'manifest.json')
    if (!existsSync(manifestPath)) return []
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (manifest.target?.vendor !== moduleJson.vendor || manifest.target?.series !== entry.series) return []
    const { contents } = JSON.parse(readFileSync(join(directory, 'references', 'sources', 'manifest.json'), 'utf8'))
    return [{ directory, manifest, contents }]
  })
  if (candidates.length !== 1) throw new Error(`build one knowledge package for ${entry.series} before packing the template`)
  builtSeries.set(entry.series, candidates[0])
}

for (const [series, input] of builtSeries) {
  input.dataRoot = join(input.directory, 'references', 'knowledge')
  input.profile = JSON.parse(readFileSync(join(input.dataRoot, 'project', 'profiles', `${series}.json`), 'utf8'))
  const sdk = input.contents?.sdk
  if (sdk === undefined || input.profile.series !== series || input.profile.vendor?.toLowerCase() !== moduleJson.vendor
    || sdk.version !== input.profile.sdk.version) throw new Error(`built knowledge package has inconsistent SDK or target for ${series}`)
  input.sdkRoot = join(input.directory, sdk.root)
  if (!existsSync(input.sdkRoot)) throw new Error(`knowledge pack SDK root is missing: ${input.sdkRoot}`)
}
for (const entry of supports) {
  const { profile, manifest, contents } = builtSeries.get(entry.series)
  if (!manifest.target?.parts?.includes(entry.part) || profile.parts?.[entry.part]?.package !== entry.packageName
    || entry.sdkVersion !== profile.sdk.version || !Object.hasOwn(profile.libraries, entry.library)
    || !Object.hasOwn(profile.parts[entry.part].startup, entry.toolchain)
    || (contents.sdk.libraries !== undefined && !contents.sdk.libraries.includes(entry.library))
    || (contents.sdk.toolchains !== undefined && !contents.sdk.toolchains.includes(entry.toolchain))
    || (entry.toolchain === 'MDK-ARM' && entry.devicePack !== profile.codegen.mdk.packId)) {
    throw new Error(`template support ${entry.part}/${entry.packageName} does not match the generation profile`)
  }
}

rmSync(outputDir, { recursive: true, force: true })
const knowledgeOut = join(outputDir, 'knowledge')
const templateOut = join(outputDir, 'template')
const preflightOut = join(outputDir, 'preflight')
for (const directory of [knowledgeOut, templateOut, preflightOut]) mkdirSync(directory, { recursive: true })

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

// ---- 1. 器件知识包归档 ----
const knowledgeArchivePath = join(knowledgeOut, `${skillId}-${version}.${archiveFormat}`)
const knowledgeArchive = writeStudioArchive(archiveFormat, knowledgeArchivePath, skillDir)
writeFileSync(join(knowledgeOut, 'manifest.json'), readFileSync(join(skillDir, 'manifest.json')))
copyFileSync(sourcesManifestPath, join(knowledgeOut, 'sources-manifest.json'))
writeJson(join(knowledgeOut, 'contents.json'), sourcesManifest.contents)

const knowledgeCatalogEntry = {
  assetId: dataManifest.id,
  kind: 'knowledge',
  version,
  title: moduleJson.skill.title,
  vendor: moduleJson.vendor,
  skillId,
  packageId: dataManifest.id,
  category: 'MCU',
  target: skillManifest.target,
  contents: sourcesManifest.contents,
  distribution: skillManifest.distribution,
  license: moduleJson.skill.license,
  tags: ['MCU', vendorJson.name, moduleJson.series],
  contentFingerprint: skillManifest.content_fingerprint,
  archive: {
    url: pathToFileURL(knowledgeArchivePath).href,
    archiveFormat,
    sha256: knowledgeArchive.sha256,
    bytes: knowledgeArchive.bytes,
  },
}

// ---- 2. 独立工程模板归档 ----
const stage = mkdtempSync(join(outputDir, '.template-'))
try {
  const copy = (source, target) => {
    const destination = join(stage, target)
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(source, destination, { recursive: true })
  }
  copy(join(templateSource, 'SKILL.md'), 'SKILL.md')
  for (const reference of templateConfig.skill.references) {
    copy(join(templateSource, reference), reference)
  }
  copy(join(templateSource, 'LICENSE-BSD-3-Clause.txt'), 'LICENSE-BSD-3-Clause.txt')
  for (const folder of ['core', 'ide']) copy(join(templateSource, folder), folder)
  execFileSync(process.execPath, [join(templateSource, 'build.mjs'), join(stage, 'project-generate.mjs')])
  const generatorBytes = readFileSync(join(stage, 'project-generate.mjs'))
  const engineVersion = /ENGINE_VERSION = '([^']+)'/u.exec(readFileSync(join(templateSource, 'engine', 'contract.mjs'), 'utf8'))?.[1]
  if (engineVersion === undefined) throw new Error('cannot read generator engine version')
  writeFileSync(join(stage, 'NOTICE.md'), [
    '# Vendor project template assets',
    '',
    'This template uses the series profile and SDK from the selected knowledge package.',
    'The Core and IDE layout follows the vendor project-generate module.',
    '',
  ].join('\n'), 'utf8')

  const templateFiles = listFiles(stage).map(file => ({ path: file.path, sha256: file.sha256, bytes: file.bytes }))
  const templateManifest = {
    format: 'template-manifest/1',
    templateId: templateConfig.templateId,
    version: templateConfig.version,
    vendor: templateConfig.vendor,
    templateKind: templateConfig.templateKind,
    supports: templateConfig.supports,
    skill: templateConfig.skill,
    generator: {
      runtime: 'node',
      entry: 'project-generate.mjs',
      protocol: 'project-generate/1',
      engineVersion,
      entrySha256: `sha256:${sha256Bytes(generatorBytes)}`,
      profiles: [...new Set(templateConfig.supports.map(entry => entry.series))],
      data: 'references/knowledge',
      dataSource: 'knowledge',
    },
    files: templateFiles,
  }
  templateManifest.contentFingerprint = contentFingerprint(templateManifest)
  writeJson(join(stage, 'manifest.json'), templateManifest)

  const templateArchivePath = join(templateOut, `${templateConfig.templateId}-${templateConfig.version}.${archiveFormat}`)
  const templateArchive = writeStudioArchive(archiveFormat, templateArchivePath, stage)
  writeFileSync(join(templateOut, 'manifest.json'), readFileSync(join(stage, 'manifest.json')))
  writeFileSync(join(templateOut, 'template-manifest.json'), readFileSync(join(stage, 'manifest.json')))

  const templateCatalogEntry = {
    assetId: templateConfig.templateId,
    kind: 'project-template',
    version: templateConfig.version,
    title: templateConfig.title,
    vendor: templateConfig.vendor,
    templateKind: templateConfig.templateKind,
    category: 'MCU',
    tags: ['基础工程'],
    distribution: templateConfig.distribution ?? 'local_only',
    license: 'BSD-3-Clause (see LICENSE-BSD-3-Clause.txt in the template archive)',
    contentFingerprint: templateManifest.contentFingerprint,
    supports: templateConfig.supports,
    archive: {
      url: pathToFileURL(templateArchivePath).href,
      archiveFormat,
      sha256: templateArchive.sha256,
      bytes: templateArchive.bytes,
    },
  }
  // ---- 3. 发布前 plan/create/verify ----
  const { profile, sdkRoot } = builtSeries.get(support.series)
  const requiredSdkPaths = [
    profile.sdk?.system,
    ...(profile.codegen.hal?.modules ?? []).filter(module => module.enabled).flatMap(module => module.sources),
    ...Object.values(profile.libraries ?? {}).flatMap(library => [
      ...(library.copyTrees ?? []).map(tree => tree.source),
      ...(library.sources ?? []),
    ]),
    ...Object.values(profile.parts ?? {}).flatMap(entry => [
      ...Object.values(entry.startup ?? {}).map(startup => startup.source),
      ...Object.values(entry.linker ?? {}).filter(linker => linker.kind === 'sdk').map(linker => linker.source),
    ]),
  ].filter(value => value !== undefined)
  const packFiles = []
  for (const [directory, extension] of [['MDK', '.pack'], ['IAR', '.zip']]) {
    const full = join(sdkRoot, 'Packs', directory)
    if (!existsSync(full)) continue
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(extension)) continue
      const file = join(full, entry.name)
      packFiles.push({ directory, file: entry.name, bytes: readFileSync(file).length, sha256: `sha256:${sha256File(file)}` })
    }
  }
  const sdkAudit = {
    packageRoot: sourcesManifest.contents.sdk.root,
    absoluteRoot: sdkRoot,
    version: sourcesManifest.contents.sdk.version,
    driversPresent: existsSync(join(sdkRoot, 'Drivers')),
    requiredPaths: {
      count: requiredSdkPaths.length,
      missing: requiredSdkPaths.filter(relative => !existsSync(join(sdkRoot, relative))),
    },
    toolchainRequiredDevicePack: support.devicePack,
    bundledPacks: packFiles,
  }
  writeJson(join(preflightOut, 'sdk-audit.json'), sdkAudit)
  const run = (command, payload, dataRoot) => {
    const result = spawnSync(process.execPath, [
      join(stage, 'project-generate.mjs'), command, '--request', JSON.stringify(payload), '--pack', stage, '--data', dataRoot,
    ], { cwd: stage, encoding: 'utf8', windowsHide: true })
    if (result.status !== 0) throw new Error(`${command} failed (${result.status}): ${result.stderr || result.stdout}`)
    return JSON.parse(result.stdout)
  }
  const runPreflight = (entry, directory) => {
    const { sdkRoot, dataRoot } = builtSeries.get(entry.series)
    mkdirSync(directory, { recursive: true })
    const request = {
      contractVersion: 'project-generate/1', part: entry.part, series: entry.series, package: entry.packageName,
      sdkRoot, sdkVersion: entry.sdkVersion, library: entry.library, toolchain: entry.toolchain,
      projectName: `${entry.part.replaceAll('-', '_')}_preflight`, projectRoot: join(directory, 'project'), driverCopy: 'need',
    }
    writeJson(join(directory, 'plan-request.json'), request)
    const planReceipt = run('plan', request, dataRoot)
    if (planReceipt.status !== 'ok' || typeof planReceipt.planHash !== 'string') throw new Error(`${entry.part} plan failed: ${JSON.stringify(planReceipt).slice(0, 400)}`)
    writeJson(join(directory, 'plan-receipt.json'), planReceipt)
    const createReceipt = run('create', { ...request, expectedPlanHash: planReceipt.planHash }, dataRoot)
    if (createReceipt.status !== 'ok' || createReceipt.planHash !== planReceipt.planHash) throw new Error(`${entry.part} create failed: ${JSON.stringify(createReceipt).slice(0, 400)}`)
    writeJson(join(directory, 'create-receipt.json'), createReceipt)
    const verifyReceipt = run('verify', { ...request, expectedPlanHash: planReceipt.planHash }, dataRoot)
    if (verifyReceipt.status !== 'ok' || verifyReceipt.planHash !== planReceipt.planHash) throw new Error(`${entry.part} verify failed: ${JSON.stringify(verifyReceipt).slice(0, 400)}`)
    writeJson(join(directory, 'verify-receipt.json'), verifyReceipt)
    return { planReceipt, createReceipt, verifyReceipt }
  }
  const { planReceipt, createReceipt, verifyReceipt } = runPreflight(support, preflightOut)
  const additionalCombinations = additionalSupports.map((entry, index) => {
    const directory = join(preflightOut, `combination-${index + 2}`)
    const { planReceipt, createReceipt, verifyReceipt } = runPreflight(entry, directory)
    return { ...entry, planHash: planReceipt.planHash, createStatus: createReceipt.status, verifyStatus: verifyReceipt.status, directory }
  })

  const generatedAt = new Date().toISOString()
  const vendorCatalog = {
    format: 'mcustudio-vendor-catalog/1',
    vendor: {
      id: vendorJson.vendor,
      name: vendorJson.name,
      ...(typeof vendorJson.homepage === 'string' && vendorJson.homepage !== '' ? { homepage: vendorJson.homepage } : {}),
    },
    generatedAt,
    entries: [
      {
        ...knowledgeCatalogEntry,
        archive: { ...knowledgeCatalogEntry.archive, url: `knowledge/${basename(knowledgeArchivePath)}` },
      },
      {
        ...templateCatalogEntry,
        archive: { ...templateCatalogEntry.archive, url: `template/${basename(templateArchivePath)}` },
      },
    ],
  }
  writeJson(join(outputDir, 'vendor-catalog.json'), vendorCatalog)
  const preflight = {
    format: 'studio-asset-preflight/1',
    generatedAt,
    fixedCombination: {
      part: support.part,
      series: support.series,
      packageName: support.packageName,
      library: support.library,
      toolchain: support.toolchain,
      sdkVersion: support.sdkVersion,
    },
    additionalCombinations,
    template: {
      templateId: templateConfig.templateId,
      version: templateConfig.version,
      contentFingerprint: templateManifest.contentFingerprint,
      archive: templateArchive,
      generator: templateManifest.generator,
    },
    knowledge: {
      skillId,
      packageId: dataManifest.id,
      version,
      contentFingerprint: skillManifest.content_fingerprint,
      archive: knowledgeArchive,
      sdk: sourcesManifest.contents.sdk,
    },
    devicePack: {
      toolchainRequired: support.devicePack,
      bundled: sourcesManifest.contents.devicePacks,
    },
    plan: {
      status: planReceipt.status,
      planHash: planReceipt.planHash,
      fileCount: Array.isArray(planReceipt.files) ? planReceipt.files.length : 0,
      warnings: planReceipt.warnings ?? [],
      gaps: planReceipt.gaps ?? [],
      requestPath: join(preflightOut, 'plan-request.json'),
      receiptPath: join(preflightOut, 'plan-receipt.json'),
    },
    create: {
      status: createReceipt.status,
      planHash: createReceipt.planHash,
      projectRoot: createReceipt.projectRoot,
      fileCount: Array.isArray(createReceipt.files) ? createReceipt.files.length : 0,
      receiptPath: join(preflightOut, 'create-receipt.json'),
    },
    verify: {
      status: verifyReceipt.status,
      planHash: verifyReceipt.planHash,
      buildCommand: verifyReceipt.buildCommand ?? planReceipt.buildCommand,
      receiptPath: join(preflightOut, 'verify-receipt.json'),
    },
    sdkAudit,
  }
  writeJson(join(preflightOut, 'preflight-summary.json'), preflight)

  // ---- 4. 审阅记录与总回执 ----
  const generatorSha256 = sha256File(join(stage, 'project-generate.mjs'))
  const querySha256 = sha256File(join(skillDir, 'query.cjs'))
  const reviews = [
    {
      skill_id: templateConfig.templateId,
      version: templateConfig.version,
      content_fingerprint: templateManifest.contentFingerprint,
      generator_sha256: generatorSha256,
      reviewed_at: generatedAt,
      reviewer: 'agent-vendor-studio-assets',
      scope: 'generator',
    },
    {
      skill_id: skillId,
      version,
      content_fingerprint: skillManifest.content_fingerprint,
      query_sha256: querySha256,
      reviewed_at: generatedAt,
      reviewer: 'agent-vendor-studio-assets',
      scope: 'query',
    },
  ]
  writeJson(join(outputDir, 'knowledge-reviews.fragment.json'), { reviews })

  const releaseReceipt = {
    format: 'studio-assets-local-release/1',
    generatedAt,
    distribution: {
      knowledge: knowledgeCatalogEntry.distribution,
      template: templateCatalogEntry.distribution,
    },
    fixedCombination: preflight.fixedCombination,
    template: {
      zipPath: templateArchivePath,
      archive: templateArchive,
      contentFingerprint: templateManifest.contentFingerprint,
      generatorSha256,
      preflight: {
        planHash: planReceipt.planHash,
        createStatus: createReceipt.status,
        verifyStatus: verifyReceipt.status,
        summaryPath: join(preflightOut, 'preflight-summary.json'),
      },
    },
    knowledge: {
      zipPath: knowledgeArchivePath,
      manifestPath: join(knowledgeOut, 'manifest.json'),
      sourcesManifestPath: join(knowledgeOut, 'sources-manifest.json'),
      archive: knowledgeArchive,
      contentFingerprint: skillManifest.content_fingerprint,
      querySha256,
      contents: sourcesManifest.contents,
      sdkAudit,
      preflight: {
        planHash: planReceipt.planHash,
        createStatus: createReceipt.status,
        verifyStatus: verifyReceipt.status,
        summaryPath: join(preflightOut, 'preflight-summary.json'),
      },
    },
    knowledgeReviewsPath: join(outputDir, 'knowledge-reviews.fragment.json'),
    vendorCatalogPath: join(outputDir, 'vendor-catalog.json'),
    vendorCatalog,
  }
  writeJson(join(outputDir, 'release-receipt.json'), releaseReceipt)

  console.log(JSON.stringify({
    outputDir,
    template: templateArchive,
    knowledge: knowledgeArchive,
    planHash: planReceipt.planHash,
    templateFingerprint: templateManifest.contentFingerprint,
    knowledgeFingerprint: skillManifest.content_fingerprint,
  }, null, 2))
} finally {
  rmSync(stage, { recursive: true, force: true })
}

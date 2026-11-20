param(
  [Parameter(Mandatory)][string]$Config,
  [Parameter(Mandatory)][string]$OutDir,
  [int]$SealTimeoutSeconds = 300
)
$ErrorActionPreference = 'Stop'

# S3 监测适配层的可行性实现：每个解析后的真实根一个 FileSystemWatcher。
# 只做实验用途：记录真实 Windows 事件、.NET 报告的错误、根的目录身份，并提供结束边界。

Add-Type -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class DirIdentity {
    public string FinalPath = "";
    public string Identity = "";
    const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    const uint FILE_SHARE_ALL = 0x1 | 0x2 | 0x4;
    const uint OPEN_EXISTING = 3;

    [StructLayout(LayoutKind.Sequential)]
    struct BY_HANDLE_FILE_INFORMATION {
        public uint FileAttributes; public uint CreationTimeLow; public uint CreationTimeHigh;
        public uint LastAccessTimeLow; public uint LastAccessTimeHigh; public uint LastWriteTimeLow;
        public uint LastWriteTimeHigh; public uint VolumeSerialNumber; public uint FileSizeHigh;
        public uint FileSizeLow; public uint NumberOfLinks; public uint FileIndexHigh; public uint FileIndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(IntPtr handle, out BY_HANDLE_FILE_INFORMATION info);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandleW(IntPtr handle, StringBuilder buffer, uint length, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    public static DirIdentity Of(string path) {
        var result = new DirIdentity { FinalPath = path };
        IntPtr handle = CreateFileW(path, 0, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, IntPtr.Zero);
        if (handle == new IntPtr(-1)) throw new IOException("open failed for " + path + " (win32=" + Marshal.GetLastWin32Error() + ")");
        try {
            BY_HANDLE_FILE_INFORMATION info;
            if (!GetFileInformationByHandle(handle, out info)) throw new IOException("identity failed for " + path + " (win32=" + Marshal.GetLastWin32Error() + ")");
            var buffer = new StringBuilder(1024);
            uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 0);
            if (length > 0) {
                string final = buffer.ToString();
                result.FinalPath = final.StartsWith(@"\\?\") ? final.Substring(4) : final;
            }
            result.Identity = string.Format("{0:x8}:{1:x8}{2:x8}", info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow);
            return result;
        } finally { CloseHandle(handle); }
    }
}

public sealed class RootWatcher : IDisposable {
    public readonly string Key;
    public long EventCount;
    public long ErrorCount;
    public string BarrierPath = "";
    public string BarrierDeliveredUtc = "";
    public readonly ManualResetEventSlim BarrierSeen = new ManualResetEventSlim(false);
    public readonly ManualResetEventSlim HoldStarted = new ManualResetEventSlim(false);
    readonly FileSystemWatcher watcher;
    readonly StreamWriter writer;
    readonly object gate;
    readonly string holdPath;
    readonly int holdMs;
    readonly ManualResetEventSlim releaseHold = new ManualResetEventSlim(false);
    readonly string root;
    long sequence;

    public RootWatcher(string key, string path, bool recursive, int bufferSize, StreamWriter sharedWriter, object sharedGate, string holdPath, int holdMs) {
        Key = key; root = path; this.writer = sharedWriter; this.gate = sharedGate;
        this.holdPath = holdPath ?? ""; this.holdMs = holdMs;
        watcher = new FileSystemWatcher(path) {
            IncludeSubdirectories = recursive,
            NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.CreationTime,
            InternalBufferSize = bufferSize,
        };
        watcher.Created += (s, e) => Add("Created", e.FullPath, null);
        watcher.Changed += (s, e) => Add("Changed", e.FullPath, null);
        watcher.Deleted += (s, e) => Add("Deleted", e.FullPath, null);
        watcher.Renamed += (s, e) => Add("Renamed", e.FullPath, e.OldFullPath);
        watcher.Error += (s, e) => AddError(e.GetException());
        watcher.EnableRaisingEvents = true;
    }

    static string Esc(string value) {
        if (string.IsNullOrEmpty(value)) return "";
        var sb = new StringBuilder(value.Length + 8);
        foreach (char c in value) {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }

    void Add(string kind, string fullPath, string oldPath) {
        long seq = Interlocked.Increment(ref sequence);
        var now = DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffffffZ");
        Interlocked.Increment(ref EventCount);
        string line = "{\"seq\":" + seq + ",\"utc\":\"" + now + "\",\"root\":\"" + Esc(Key) + "\",\"kind\":\"" + kind + "\",\"path\":\"" + Esc(fullPath) + "\",\"oldPath\":" + (oldPath == null ? "null" : "\"" + Esc(oldPath) + "\"") + "}";
        lock (gate) { writer.WriteLine(line); writer.Flush(); }
        // 结束边界屏障：屏障文件的事件到达，说明同一句柄上更早的变更都已派发。
        if (BarrierPath.Length > 0 && string.Equals(fullPath, BarrierPath, StringComparison.OrdinalIgnoreCase)) {
            BarrierDeliveredUtc = now;
            BarrierSeen.Set();
        }
        if (kind == "Created" && holdPath.Length > 0 && string.Equals(fullPath, holdPath, StringComparison.OrdinalIgnoreCase)) {
            HoldStarted.Set();
            releaseHold.Wait(holdMs);
        }
    }

    void AddError(Exception error) {
        long seq = Interlocked.Increment(ref sequence);
        var now = DateTimeOffset.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffffffZ");
        Interlocked.Increment(ref ErrorCount);
        string text = error == null ? "unknown watcher error" : error.GetType().FullName + ": " + error.Message;
        string line = "{\"seq\":" + seq + ",\"utc\":\"" + now + "\",\"root\":\"" + Esc(Key) + "\",\"kind\":\"Error\",\"path\":\"" + Esc(root) + "\",\"oldPath\":null,\"error\":\"" + Esc(text) + "\"}";
        lock (gate) { writer.WriteLine(line); writer.Flush(); }
    }

    public void ReleaseHold() { releaseHold.Set(); }

    public void SetBarrier(string path) { BarrierPath = path ?? ""; }

    public void Dispose() {
        ReleaseHold();
        try { watcher.EnableRaisingEvents = false; } catch { }
        watcher.Dispose();
    }
}
"@

if (!(Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$settings = Get-Content -Raw -LiteralPath $Config | ConvertFrom-Json
$stamp = { [DateTimeOffset]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffffffZ') }

$eventsPath = Join-Path $OutDir 'watch-events.jsonl'
$writer = [IO.StreamWriter]::new($eventsPath, $false, [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
$gate = [object]::new()
$watchers = @()
$armedRoots = @()

try {
  foreach ($root in $settings.roots) {
    $identity = [DirIdentity]::Of($root.path)
    $watcher = [RootWatcher]::new(
      $root.key, $root.path,
      [bool]$root.recursive,
      $(if ($root.bufferSize) { [int]$root.bufferSize } else { 8192 }),
      $writer, $gate,
      $(if ($root.holdPath) { [string]$root.holdPath } else { '' }),
      $(if ($root.holdMs) { [int]$root.holdMs } else { 0 }))
    $watchers += $watcher
    $armedRoots += [ordered]@{
      key = $root.key; path = $root.path; recursive = [bool]$root.recursive
      bufferSize = $(if ($root.bufferSize) { [int]$root.bufferSize } else { 8192 })
      barrierDir = $(if ($root.barrierDir) { [string]$root.barrierDir } else { '' })
      finalPathAtArm = $identity.FinalPath; identityAtArm = $identity.Identity
    }
  }

  # 就绪屏障：订阅已建立后再等一小段，确保起始快照只会在 armed 之后进行。
  Start-Sleep -Milliseconds 80
  $armed = [ordered]@{ armedUtc = (& $stamp); pid = $PID; drainMs = [int]$settings.drainMs; roots = $armedRoots }
  $armed | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $OutDir 'armed.json') -Encoding utf8

  $sealRequest = Join-Path $OutDir 'seal.req'
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds($SealTimeoutSeconds)
  while (!(Test-Path -LiteralPath $sealRequest)) {
    if ([DateTimeOffset]::UtcNow -gt $deadline) { throw 'Timed out waiting for seal request' }
    Start-Sleep -Milliseconds 10
  }
  $requestedUtc = & $stamp
  $eventsAtRequest = 0
  foreach ($watcher in $watchers) { $eventsAtRequest += $watcher.EventCount }

  # 结束边界：在每个被监测的根里放一个屏障文件。同一订阅句柄上的变更按顺序派发，
  # 因此收到屏障事件即可证明它之前的事件都已消费；固定排空只作为兜底，不作为证据。
  $token = [Guid]::NewGuid().ToString('N').Substring(0, 8)
  $sentinel = ".s3-seal-$token"
  $barrierDirs = @()
  for ($i = 0; $i -lt $watchers.Count; $i++) {
    if ($armedRoots[$i].barrierDir -eq '') { continue }
    $watchers[$i].SetBarrier((Join-Path $armedRoots[$i].barrierDir $sentinel))
    if ($barrierDirs -notcontains $armedRoots[$i].barrierDir) { $barrierDirs += $armedRoots[$i].barrierDir }
  }
  $barrierCreatedUtc = & $stamp
  foreach ($dir in $barrierDirs) { [IO.File]::WriteAllText((Join-Path $dir $sentinel), $token) }
  $barrierTimeoutMs = $(if ($settings.barrierTimeoutMs) { [int]$settings.barrierTimeoutMs } else { 5000 })
  $barrierOk = $true
  $barrierDeliveredUtc = ''
  $barrierRoots = @()
  for ($i = 0; $i -lt $watchers.Count; $i++) {
    if ($armedRoots[$i].barrierDir -eq '') {
      $barrierRoots += [ordered]@{ key = $armedRoots[$i].key; sentinel = $null; deliveredUtc = $null; ok = $null }
      continue
    }
    $delivered = $watchers[$i].BarrierSeen.Wait($barrierTimeoutMs)
    if (-not $delivered) { $barrierOk = $false }
    $deliveredUtc = if ($delivered) { $watchers[$i].BarrierDeliveredUtc } else { '' }
    if ($deliveredUtc -gt $barrierDeliveredUtc) { $barrierDeliveredUtc = $deliveredUtc }
    $barrierRoots += [ordered]@{ key = $armedRoots[$i].key; sentinel = (Join-Path $armedRoots[$i].barrierDir $sentinel); deliveredUtc = $(if ($delivered) { $deliveredUtc } else { $null }); ok = $delivered }
  }

  Start-Sleep -Milliseconds ([int]$settings.drainMs)
  $sealedUtc = & $stamp

  $writer.Flush()
  $sealedRoots = @()
  $eventTotal = 0
  $errorTotal = 0
  for ($i = 0; $i -lt $watchers.Count; $i++) {
    $watcher = $watchers[$i]
    $identity = [DirIdentity]::Of($armedRoots[$i].path)
    $eventTotal += $watcher.EventCount
    $errorTotal += $watcher.ErrorCount
    $sealedRoots += [ordered]@{
      key = $armedRoots[$i].key
      path = $armedRoots[$i].path
      finalPathAtArm = $armedRoots[$i].finalPathAtArm
      finalPathAtSeal = $identity.FinalPath
      identityAtArm = $armedRoots[$i].identityAtArm
      identityAtSeal = $identity.Identity
      eventCount = $watcher.EventCount
      errorCount = $watcher.ErrorCount
    }
  }

  $sealed = [ordered]@{
    sealRequestedUtc = $requestedUtc; sealedUtc = $sealedUtc; drainMs = [int]$settings.drainMs
    eventsAtSealRequest = $eventsAtRequest
    barrier = [ordered]@{
      token = $token; sentinel = $sentinel; ok = $barrierOk
      createdUtc = $barrierCreatedUtc; deliveredUtc = $(if ($barrierDeliveredUtc -ne '') { $barrierDeliveredUtc } else { $null })
      timeoutMs = $barrierTimeoutMs; roots = $barrierRoots
      assumption = 'ReadDirectoryChangesW 对同一句柄按发生顺序报告；屏障事件之后到达的通知属于边界外。'
    }
    eventCount = $eventTotal; errorCount = $errorTotal; roots = $sealedRoots
  }
  $sealed | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $OutDir 'sealed.json') -Encoding utf8
  Write-Output ($sealed | ConvertTo-Json -Depth 6 -Compress)
} finally {
  foreach ($watcher in $watchers) { $watcher.Dispose() }
  $writer.Dispose()
}

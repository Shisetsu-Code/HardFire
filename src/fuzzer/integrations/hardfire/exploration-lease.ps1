$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
$mutex=$null;$held=$false;$handle=$null
try {
 $q=[Console]::In.ReadToEnd() | ConvertFrom-Json
 $lease=[IO.Path]::GetFullPath($q.lease)
 $sha=[Security.Cryptography.SHA256]::Create()
 $hash=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($lease.ToUpperInvariant()))).Replace('-','');$sha.Dispose()
 $mutex=New-Object Threading.Mutex($false,('Local\FuzzerExploration-'+$hash))
 try {$held=$mutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$held=$true}
 if(!$held){throw 'ALREADY_OWNED'}
 if([IO.File]::Exists($lease)) {
  $owner=[IO.File]::ReadAllText($lease) | ConvertFrom-Json
  $ownerPid=0
  if(![int]::TryParse([string]$owner.pid,[ref]$ownerPid) -or $ownerPid -le 0){throw 'ALREADY_OWNED'}
  $alive=$true
  try {$process=[Diagnostics.Process]::GetProcessById($ownerPid);$process.Dispose()} catch [ArgumentException] {$alive=$false}
  if($alive){throw 'ALREADY_OWNED'}
  [IO.File]::Delete($lease)
 }
 $handle=[IO.File]::Open($lease,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
 $bytes=[Text.Encoding]::UTF8.GetBytes((@{pid=[int]$q.pid;token=$q.token;createdAt=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json -Compress))
 $handle.Write($bytes,0,$bytes.Length);$handle.Flush($true);$handle.Dispose();$handle=$null
 [Console]::WriteLine('{"ok":true}')
} catch {
 [Console]::WriteLine((@{ok=$false;error=$_.Exception.Message} | ConvertTo-Json -Compress))
} finally {
 if($handle){$handle.Dispose()};if($held){$mutex.ReleaseMutex()};if($mutex){$mutex.Dispose()}
}

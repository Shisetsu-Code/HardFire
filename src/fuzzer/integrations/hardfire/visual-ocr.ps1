$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
$taskAsTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Await-VisualOperation($operation, $resultType) {
    $taskPending = $taskAsTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $taskPending.Wait()
    return $taskPending.Result
}
$taskEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
while ($null -ne ($taskLine = [Console]::ReadLine())) {
    $taskRequest = $null
    $taskStream = $null
    $taskBitmap = $null
    try {
        $taskRequest = $taskLine | ConvertFrom-Json
        if ($null -eq $taskEngine) { throw 'OCR_LANGUAGE_UNAVAILABLE' }
        $taskFile = Await-VisualOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($taskRequest.path)) ([Windows.Storage.StorageFile])
        $taskStream = Await-VisualOperation ($taskFile.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $taskDecoder = Await-VisualOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($taskStream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $taskBitmap = Await-VisualOperation ($taskDecoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        if ($taskBitmap.PixelWidth -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension -or $taskBitmap.PixelHeight -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) { throw 'OCR_IMAGE_TOO_LARGE' }
        $taskResult = Await-VisualOperation ($taskEngine.RecognizeAsync($taskBitmap)) ([Windows.Media.Ocr.OcrResult])
        $taskLines = @($taskResult.Lines | ForEach-Object {
            @{text=$_.Text; words=@($_.Words | ForEach-Object { @{text=$_.Text; rect=@{x=$_.BoundingRect.X; y=$_.BoundingRect.Y; width=$_.BoundingRect.Width; height=$_.BoundingRect.Height}} })}
        })
        @{id=$taskRequest.id; available=$true; text=$taskResult.Text; lines=$taskLines; width=$taskBitmap.PixelWidth; height=$taskBitmap.PixelHeight} | ConvertTo-Json -Compress -Depth 8 | ForEach-Object { [Console]::WriteLine($_) }
    } catch {
        @{id=$taskRequest.id; available=$false; text=''; lines=@(); error=$_.Exception.Message} | ConvertTo-Json -Compress -Depth 4 | ForEach-Object { [Console]::WriteLine($_) }
    } finally {
        if ($null -ne $taskBitmap) { $taskBitmap.Dispose() }
        if ($null -ne $taskStream) { $taskStream.Dispose() }
    }
}

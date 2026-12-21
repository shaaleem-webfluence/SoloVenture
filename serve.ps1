$ErrorActionPreference = 'Stop'
$root = (Resolve-Path $PSScriptRoot).Path.TrimEnd('\')
$rootPrefix = $root + '\'
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 8765)
$listener.Start()
Write-Host 'NOIR preview running at http://127.0.0.1:8765/'
Write-Host 'Press Ctrl+C to stop.'

$mimeTypes = @{
  '.html' = 'text/html; charset=utf-8'; '.css' = 'text/css; charset=utf-8'
  '.js' = 'text/javascript; charset=utf-8'; '.jpeg' = 'image/jpeg'; '.jpg' = 'image/jpeg'
  '.png' = 'image/png'; '.svg' = 'image/svg+xml'; '.webm' = 'video/webm'; '.mp4' = 'video/mp4'
}

try {
  while ($listener) {
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::ASCII, $false, 1024, $true)
      $requestLine = $reader.ReadLine()
      if (-not $requestLine) { continue }
      $parts = $requestLine.Split(' ')
      $method = $parts[0]
      $uri = [Uri]::new("http://127.0.0.1$($parts[1])")
      $headers = @{}
      while ($true) {
        $line = $reader.ReadLine()
        if ([string]::IsNullOrEmpty($line)) { break }
        $separator = $line.IndexOf(':')
        if ($separator -gt 0) { $headers[$line.Substring(0, $separator)] = $line.Substring($separator + 1).Trim() }
      }

      $relative = [Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart('/'))
      if ([string]::IsNullOrWhiteSpace($relative)) { $relative = 'index.html' }
      $filePath = [IO.Path]::GetFullPath((Join-Path $root $relative))
      $status = '200 OK'
      $body = [byte[]]@()
      $contentType = 'application/octet-stream'
      $contentRange = ''
      $bodyLength = 0
      $fileOffset = 0
      if (-not $filePath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -and $filePath -ne (Join-Path $root 'index.html')) {
        $status = '403 Forbidden'
      } elseif (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
        $status = '404 Not Found'
      } elseif ($method -notin @('GET', 'HEAD')) {
        $status = '405 Method Not Allowed'
      } else {
        $fileLength = (Get-Item -LiteralPath $filePath).Length
        $extension = [IO.Path]::GetExtension($filePath).ToLowerInvariant()
        if ($mimeTypes.ContainsKey($extension)) { $contentType = $mimeTypes[$extension] }
        if ($headers['Range'] -match '^bytes=(\d+)-(\d*)$') {
          $start = [int64]$Matches[1]
          $end = if ($Matches[2]) { [Math]::Min([int64]$Matches[2], $fileLength - 1) } else { $fileLength - 1 }
          if ($start -gt $end -or $start -ge $fileLength) {
            $status = '416 Range Not Satisfiable'
          } else {
            $status = '206 Partial Content'
            $contentRange = "Content-Range: bytes $start-$end/$fileLength" + [char]13 + [char]10
            $fileOffset = $start
            $bodyLength = $end - $start + 1
          }
        } elseif ($headers['Range'] -match '^bytes=-(\d+)$') {
          $suffixLength = [int64]$Matches[1]
          $start = [Math]::Max([int64]0, $fileLength - $suffixLength)
          $end = $fileLength - 1
          if ($start -gt $end -or $start -ge $fileLength) {
            $status = '416 Range Not Satisfiable'
          } else {
            $status = '206 Partial Content'
            $contentRange = "Content-Range: bytes $start-$end/$fileLength" + [char]13 + [char]10
            $fileOffset = $start
            $bodyLength = $end - $start + 1
          }
        } else { $bodyLength = $fileLength }
      }

      $crlf = [string][char]13 + [char]10
      $responseHeaders = "HTTP/1.1 $status$crlf" + "Content-Type: $contentType$crlf" + "Content-Length: $bodyLength$crlf" + "Accept-Ranges: bytes$crlf" + $contentRange + $crlf
      $headerBytes = [Text.Encoding]::ASCII.GetBytes($responseHeaders)
      $stream.Write($headerBytes, 0, $headerBytes.Length)
      if ($method -ne 'HEAD' -and $bodyLength -gt 0 -and $status -ne '416 Range Not Satisfiable') {
        $fileStream = [IO.File]::OpenRead($filePath)
        try {
          $fileStream.Seek($fileOffset, [IO.SeekOrigin]::Begin) | Out-Null
          $buffer = [byte[]]::new(65536)
          $remaining = $bodyLength
          while ($remaining -gt 0) {
            $readLength = [int][Math]::Min($buffer.Length, $remaining)
            $read = $fileStream.Read($buffer, 0, $readLength)
            if ($read -le 0) { break }
            $stream.Write($buffer, 0, $read)
            $remaining -= $read
          }
        } finally { $fileStream.Dispose() }
      }
      $stream.Flush()
    } finally {
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$iconFolder = Join-Path (Split-Path -Parent $PSScriptRoot) 'icons'
[void][System.IO.Directory]::CreateDirectory($iconFolder)

foreach ($size in 16, 32, 48, 128) {
    $image = [System.Drawing.Bitmap]::new($size, $size)
    $canvas = [System.Drawing.Graphics]::FromImage($image)
    $canvas.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $canvas.ScaleTransform($size / 128, $size / 128)

    $tile = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $tile.AddArc(0, 0, 56, 56, 180, 90)
    $tile.AddArc(72, 0, 56, 56, 270, 90)
    $tile.AddArc(72, 72, 56, 56, 0, 90)
    $tile.AddArc(0, 72, 56, 56, 90, 90)
    $tile.CloseFigure()
    $blue = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#244cb0'))
    $canvas.FillPath($blue, $tile)

    $line = [System.Drawing.Pen]::new([System.Drawing.Color]::White, 9)
    $line.StartCap = $line.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $canvas.DrawLine($line, 33, 40, 96, 40)
    $canvas.DrawLine($line, 33, 63, 76, 63)
    $canvas.DrawLine($line, 33, 86, 56, 86)

    $spark = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#b9d1ff'))
    $canvas.FillPolygon($spark, [System.Drawing.Point[]]@(
        [System.Drawing.Point]::new(88, 66), [System.Drawing.Point]::new(93, 79),
        [System.Drawing.Point]::new(107, 85), [System.Drawing.Point]::new(93, 91),
        [System.Drawing.Point]::new(88, 104), [System.Drawing.Point]::new(82, 91),
        [System.Drawing.Point]::new(69, 85), [System.Drawing.Point]::new(82, 79)
    ))

    $image.Save((Join-Path $iconFolder "$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $spark.Dispose()
    $line.Dispose()
    $blue.Dispose()
    $tile.Dispose()
    $canvas.Dispose()
    $image.Dispose()
}

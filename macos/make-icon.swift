import Cocoa

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: make-icon.swift <iconset-dir>\n", stderr)
    exit(1)
}

let outDir = URL(fileURLWithPath: CommandLine.arguments[1])
try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

let specs: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

for (name, px) in specs {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: px,
        pixelsHigh: px,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!
    rep.size = NSSize(width: px, height: px)

    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    let s = CGFloat(px)
    let inset = s * 0.08
    let cardRect = NSRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let path = NSBezierPath(roundedRect: cardRect, xRadius: s * 0.22, yRadius: s * 0.22)

    let bgGrad = NSGradient(colors: [
        NSColor(red: 0.05, green: 0.09, blue: 0.19, alpha: 1.0),
        NSColor(red: 0.02, green: 0.04, blue: 0.09, alpha: 1.0),
    ])!
    bgGrad.draw(in: path, angle: -90)

    NSColor(red: 0.23, green: 0.51, blue: 0.96, alpha: 0.45).setStroke()
    path.lineWidth = max(1.0, s * 0.025)
    path.stroke()

    let badgeSize = s * 0.48
    let badgeRect = NSRect(x: (s - badgeSize) / 2, y: (s - badgeSize) / 2, width: badgeSize, height: badgeSize)
    let badgePath = NSBezierPath(roundedRect: badgeRect, xRadius: badgeSize * 0.28, yRadius: badgeSize * 0.28)
    let blueGrad = NSGradient(colors: [
        NSColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 1.0),
        NSColor(red: 0.15, green: 0.39, blue: 0.92, alpha: 1.0),
    ])!
    blueGrad.draw(in: badgePath, angle: -90)

    // Draw crisp 4-point sparkle star inside badge
    let cx = s / 2
    let cy = s / 2
    let rOuter = badgeSize * 0.30
    let rInner = badgeSize * 0.11
    let star = NSBezierPath()
    for i in 0..<8 {
        let angle = CGFloat(i) * .pi / 4.0
        let r = i % 2 == 0 ? rOuter : rInner
        let pt = NSPoint(x: cx + cos(angle) * r, y: cy + sin(angle) * r)
        if i == 0 { star.move(to: pt) } else { star.line(to: pt) }
    }
    star.close()
    NSColor.white.setFill()
    star.fill()

    NSGraphicsContext.restoreGraphicsState()
    let data = rep.representation(using: .png, properties: [:])!
    try data.write(to: outDir.appendingPathComponent(name))
}

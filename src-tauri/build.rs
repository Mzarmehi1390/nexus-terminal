//! Build script: generates the app icon set from `assets/icon.png` and then runs
//! tauri-build. The icons are generated here so the repository does not have to
//! carry binary ICO files: one PNG artwork is the single source of truth.

use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

const SIZES: [u32; 6] = [256, 128, 64, 48, 32, 16];

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let icons_dir = manifest.join("icons");
    let source = manifest.join("..").join("assets").join("icon.png");
    println!("cargo:rerun-if-changed={}", source.display());

    if let Err(err) = generate_icons(&source, &icons_dir) {
        panic!("failed to generate app icons from {}: {err}", source.display());
    }

    let attrs = tauri_build::Attributes::new().windows_attributes(
        tauri_build::WindowsAttributes::new().window_icon_path(icons_dir.join("icon.ico")),
    );
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}

fn generate_icons(source: &Path, out_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let img = image::open(source).map_err(|e| e.to_string())?;
    // Tauri embeds the PNG window icon as RGBA, so every generated PNG is
    // converted to 8-bit RGBA before resizing (the source may be RGB or indexed).
    let rgba = image::DynamicImage::ImageRgba8(img.to_rgba8());

    // The window icon: 256x256 PNG.
    let main = rgba.resize_exact(256, 256, image::imageops::FilterType::Lanczos3);
    main.save(out_dir.join("icon.png")).map_err(|e| e.to_string())?;

    // The individual PNG sizes Linux bundles install as hicolor icons
    // (32x32.png, 128x128.png and the 2x 256px variant) need real files.
    for (name, size) in [
        ("32x32.png", 32u32),
        ("128x128.png", 128u32),
        ("128x128@2x.png", 256u32),
    ] {
        let resized = rgba.resize_exact(size, size, image::imageops::FilterType::Lanczos3);
        resized
            .save(out_dir.join(name))
            .map_err(|e| e.to_string())?;
    }

    // A multi-size ICO whose entries are PNG-compressed (valid since Windows Vista).
    let mut pngs: Vec<Vec<u8>> = Vec::new();
    for size in SIZES {
        let resized = rgba.resize_exact(size, size, image::imageops::FilterType::Lanczos3);
        let mut buf = Vec::new();
        resized
            .write_to(&mut Cursor::new(&mut buf), image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        pngs.push(buf);
    }

    let count = pngs.len();
    let mut out = Vec::new();
    out.extend_from_slice(&0u16.to_le_bytes()); // reserved
    out.extend_from_slice(&1u16.to_le_bytes()); // type: icon
    out.extend_from_slice(&(count as u16).to_le_bytes());
    let mut offset = 6 + 16 * count;
    for (i, png) in pngs.iter().enumerate() {
        let size = SIZES[i];
        let byte = if size >= 256 { 0u8 } else { size as u8 };
        out.push(byte); // width (0 means 256)
        out.push(byte); // height
        out.push(0); // palette
        out.push(0); // reserved
        out.extend_from_slice(&1u16.to_le_bytes()); // planes
        out.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
        out.extend_from_slice(&(png.len() as u32).to_le_bytes());
        out.extend_from_slice(&(offset as u32).to_le_bytes());
        offset += png.len();
    }
    for png in &pngs {
        out.extend_from_slice(png);
    }
    fs::write(out_dir.join("icon.ico"), out).map_err(|e| e.to_string())?;
    Ok(())
}

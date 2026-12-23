//! Gives the exe its icon and its name (Task Manager, the Start menu and "Open with" show them).
include!("src/icon.rs");

fn main() {
    println!("cargo:rerun-if-changed=src/icon.rs");
    if std::env::var_os("CARGO_CFG_WINDOWS").is_none() {
        return;
    }
    let ico = std::path::Path::new(&std::env::var_os("OUT_DIR").unwrap()).join("slipway.ico");
    std::fs::write(&ico, ico_file(&[16, 20, 24, 32, 40, 48, 64, 128])).unwrap();
    winresource::WindowsResource::new()
        .set_icon(ico.to_str().unwrap())
        .set("FileDescription", "Slipway")
        .set("ProductName", "Slipway")
        .compile()
        .unwrap();
}

/// An .ico file with one 32-bit picture per size.
fn ico_file(sizes: &[u32]) -> Vec<u8> {
    let mut head = vec![0, 0, 1, 0];
    head.extend((sizes.len() as u16).to_le_bytes());
    let mut body = Vec::new();
    for &n in sizes {
        let mask = (n.div_ceil(32) * 4 * n) as usize;
        let len = 40 + (n * n * 4) as usize + mask;
        head.extend([n as u8, n as u8, 0, 0, 1, 0, 32, 0]);
        head.extend((len as u32).to_le_bytes());
        head.extend(((6 + 16 * sizes.len() + body.len()) as u32).to_le_bytes());
        // BITMAPINFOHEADER; the height counts the picture and its mask.
        body.extend(40u32.to_le_bytes());
        body.extend(n.to_le_bytes());
        body.extend((n * 2).to_le_bytes());
        body.extend([1, 0, 32, 0]);
        body.extend([0; 24]);
        for row in rgba(n).chunks((n * 4) as usize).rev() {
            for p in row.chunks(4) {
                body.extend([p[2], p[1], p[0], p[3]]);
            }
        }
        body.extend(vec![0; mask]);
    }
    head.extend(body);
    head
}

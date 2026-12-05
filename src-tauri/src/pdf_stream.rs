use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

pub const MAX_STREAM_PDF_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const MAX_RANGE_CHUNK: usize = 16 * 1024 * 1024;
const INSPECT_BUF_SIZE: usize = 64 * 1024;

#[derive(serde::Serialize, Debug, Clone, PartialEq, Eq)]
pub struct PdfStreamMetadata {
    pub size: u64,
    pub signature: String,
}

const SHA256_INIT: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/// Streaming FIPS 180-4 SHA-256 hasher.
pub struct Sha256 {
    state: [u32; 8],
    total_bytes: u64,
    block: [u8; 64],
    block_len: usize,
}

impl Sha256 {
    pub fn new() -> Self {
        Self {
            state: SHA256_INIT,
            total_bytes: 0,
            block: [0u8; 64],
            block_len: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.saturating_add(data.len() as u64);
        if self.block_len > 0 {
            let take = (64 - self.block_len).min(data.len());
            self.block[self.block_len..self.block_len + take].copy_from_slice(&data[..take]);
            self.block_len += take;
            data = &data[take..];
            if self.block_len == 64 {
                let block = self.block;
                compress(&mut self.state, &block);
                self.block_len = 0;
            }
        }
        while data.len() >= 64 {
            let (chunk, rest) = data.split_at(64);
            compress(&mut self.state, chunk);
            data = rest;
        }
        if !data.is_empty() {
            self.block[..data.len()].copy_from_slice(data);
            self.block_len = data.len();
        }
    }

    pub fn finalize_hex(mut self) -> String {
        let total_bits = self.total_bytes.wrapping_mul(8);
        self.block[self.block_len] = 0x80;
        self.block_len += 1;
        if self.block_len > 56 {
            self.block[self.block_len..64].fill(0);
            let block = self.block;
            compress(&mut self.state, &block);
            self.block_len = 0;
        }
        self.block[self.block_len..56].fill(0);
        self.block[56..64].copy_from_slice(&total_bits.to_be_bytes());
        let block = self.block;
        compress(&mut self.state, &block);

        let mut hex = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{word:08x}");
        }
        hex
    }
}

fn compress(state: &mut [u32; 8], block: &[u8]) {
    let mut w = [0u32; 64];
    for i in 0..16 {
        let j = i * 4;
        w[i] = u32::from_be_bytes([block[j], block[j + 1], block[j + 2], block[j + 3]]);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

fn validate_pdf_path(path: &Path) -> Result<std::fs::Metadata, String> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
    {
        return Err("请选择 PDF 文件".into());
    }
    let meta = std::fs::metadata(path)
        .map_err(|_| "找不到文件，可能已移动或改名。请重新打开该 PDF。".to_string())?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_STREAM_PDF_BYTES {
        return Err("当前版本支持 2 GB 以内的有效 PDF".into());
    }
    Ok(meta)
}

pub fn inspect_pdf_file(path: &Path) -> Result<PdfStreamMetadata, String> {
    let meta = validate_pdf_path(path)?;
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; INSPECT_BUF_SIZE];
    let mut head = Vec::with_capacity(1024);

    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        if head.len() < 1024 {
            let take = (1024 - head.len()).min(n);
            head.extend_from_slice(&buf[..take]);
        }
        hasher.update(&buf[..n]);
    }

    if !head.windows(5).any(|w| w == b"%PDF-") {
        return Err("文件内容不是有效的 PDF".into());
    }

    Ok(PdfStreamMetadata {
        size: meta.len(),
        signature: format!("sha256:{}", hasher.finalize_hex()),
    })
}

pub fn read_pdf_range_bytes(path: &Path, offset: u64, length: usize) -> Result<Vec<u8>, String> {
    let meta = validate_pdf_path(path)?;
    let size = meta.len();
    if offset >= size || length == 0 {
        return Ok(Vec::new());
    }
    let available = (size - offset) as usize;
    let to_read = length.min(MAX_RANGE_CHUNK).min(available);
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(to_read);
    file.take(to_read as u64)
        .read_to_end(&mut out)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[tauri::command]
pub async fn inspect_pdf(path: String) -> Result<PdfStreamMetadata, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_pdf_file(&PathBuf::from(path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_pdf_range(
    path: String,
    offset: u64,
    length: usize,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        read_pdf_range_bytes(&PathBuf::from(path), offset, length)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors_and_chunks() {
        assert_eq!(
            Sha256::new().finalize_hex(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        let mut h = Sha256::new();
        h.update(b"abc");
        assert_eq!(
            h.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let payload = vec![b'A'; 1000];
        let mut whole = Sha256::new();
        whole.update(&payload);
        let mut chunked = Sha256::new();
        for piece in payload.chunks(13) {
            chunked.update(piece);
        }
        assert_eq!(whole.finalize_hex(), chunked.finalize_hex());
    }

    #[test]
    fn inspect_and_range_read_handle_valid_and_invalid_files() {
        let dir = std::env::temp_dir().join(format!(
            "rhine-stream-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pdf_path = dir.join("sample.pdf");
        let content = b"%PDF-1.7\nhello world range stream test!";
        std::fs::write(&pdf_path, content).unwrap();

        let meta = inspect_pdf_file(&pdf_path).unwrap();
        assert_eq!(meta.size, content.len() as u64);
        assert!(meta.signature.starts_with("sha256:"));

        assert_eq!(
            read_pdf_range_bytes(&pdf_path, 9, 11).unwrap(),
            b"hello world"
        );
        assert_eq!(
            read_pdf_range_bytes(&pdf_path, content.len() as u64 - 5, 100).unwrap(),
            b"test!"
        );
        assert!(read_pdf_range_bytes(&pdf_path, 500, 16).unwrap().is_empty());

        let bad_pdf = dir.join("bad.pdf");
        std::fs::write(&bad_pdf, b"not a pdf header").unwrap();
        assert!(inspect_pdf_file(&bad_pdf).is_err());

        let txt_path = dir.join("notes.txt");
        std::fs::write(&txt_path, b"%PDF-1.7").unwrap();
        assert!(inspect_pdf_file(&txt_path).is_err());

        std::fs::remove_dir_all(&dir).unwrap();
    }
}

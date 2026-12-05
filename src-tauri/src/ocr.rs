#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, PartialEq)]
pub struct OcrLine {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone, PartialEq)]
pub struct OcrResult {
    pub text: String,
    pub lines: Vec<OcrLine>,
    pub engine: String,
}

#[derive(serde::Serialize, Debug, Clone)]
pub struct OcrCapability {
    pub available: bool,
    pub engine: String,
}

const MAX_OCR_PNG_BYTES: usize = 24 * 1024 * 1024;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

fn validate_png_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 8 || bytes.len() > MAX_OCR_PNG_BYTES || &bytes[..8] != PNG_MAGIC {
        return Err("OCR 输入必须是有效的 PNG 图像（24 MB 以内）".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{OcrCapability, OcrLine, OcrResult};
    use objc2::{
        msg_send,
        rc::{autoreleasepool, Allocated, Retained},
        runtime::{AnyClass, AnyObject, Bool},
        sel, Encode, Encoding,
    };
    use objc2_foundation::NSString;
    use std::ffi::c_void;

    #[link(name = "Vision", kind = "framework")]
    extern "C" {}

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Copy, Clone, Debug)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    unsafe impl Encode for CGPoint {
        const ENCODING: Encoding =
            Encoding::Struct("CGPoint", &[Encoding::Double, Encoding::Double]);
    }

    unsafe impl Encode for CGSize {
        const ENCODING: Encoding =
            Encoding::Struct("CGSize", &[Encoding::Double, Encoding::Double]);
    }

    unsafe impl Encode for CGRect {
        const ENCODING: Encoding =
            Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
    }

    pub fn capability() -> OcrCapability {
        let available = AnyClass::get(c"VNRecognizeTextRequest").is_some()
            && AnyClass::get(c"VNImageRequestHandler").is_some();
        OcrCapability {
            available,
            engine: "macos-vision".into(),
        }
    }

    pub fn recognize_png(bytes: &[u8]) -> Result<OcrResult, String> {
        autoreleasepool(|_| {
            let ns_data_cls = AnyClass::get(c"NSData").ok_or("缺少 Foundation NSData")?;
            let ns_array_cls = AnyClass::get(c"NSArray").ok_or("缺少 Foundation NSArray")?;
            let ns_dict_cls =
                AnyClass::get(c"NSDictionary").ok_or("缺少 Foundation NSDictionary")?;
            let req_cls =
                AnyClass::get(c"VNRecognizeTextRequest").ok_or("系统不支持 Apple Vision OCR")?;
            let handler_cls =
                AnyClass::get(c"VNImageRequestHandler").ok_or("系统不支持 Vision 图像处理")?;

            let data: Option<Retained<AnyObject>> = unsafe {
                msg_send![ns_data_cls, dataWithBytes: bytes.as_ptr() as *const c_void, length: bytes.len()]
            };
            let data = data.ok_or("无法构造图像缓冲区")?;

            let req: Retained<AnyObject> = unsafe { msg_send![req_cls, new] };
            let _: () = unsafe { msg_send![&*req, setRecognitionLevel: 0isize] };
            let _: () = unsafe { msg_send![&*req, setUsesLanguageCorrection: Bool::YES] };
            let supports_auto: Bool = unsafe {
                msg_send![&*req, respondsToSelector: sel!(setAutomaticallyDetectsLanguage:)]
            };
            if supports_auto.as_bool() {
                let _: () = unsafe { msg_send![&*req, setAutomaticallyDetectsLanguage: Bool::YES] };
            }

            let lang_zh_hans = NSString::from_str("zh-Hans");
            let lang_zh_hant = NSString::from_str("zh-Hant");
            let lang_en = NSString::from_str("en-US");
            let lang_ptrs: [*const AnyObject; 3] = [
                (&*lang_zh_hans as *const NSString).cast(),
                (&*lang_zh_hant as *const NSString).cast(),
                (&*lang_en as *const NSString).cast(),
            ];
            let langs: Retained<AnyObject> = unsafe {
                msg_send![ns_array_cls, arrayWithObjects: lang_ptrs.as_ptr(), count: lang_ptrs.len()]
            };
            let _: () = unsafe { msg_send![&*req, setRecognitionLanguages: &*langs] };

            let options: Retained<AnyObject> = unsafe { msg_send![ns_dict_cls, dictionary] };
            let alloc: Allocated<AnyObject> = unsafe { msg_send![handler_cls, alloc] };
            let handler: Option<Retained<AnyObject>> =
                unsafe { msg_send![alloc, initWithData: &*data, options: &*options] };
            let handler = handler.ok_or("无法初始化 Vision 图像处理器")?;

            let req_ptr: *const AnyObject = &*req;
            let requests: Retained<AnyObject> = unsafe {
                msg_send![ns_array_cls, arrayWithObjects: &req_ptr as *const *const AnyObject, count: 1usize]
            };
            let mut err: *mut AnyObject = std::ptr::null_mut();
            let ok: Bool =
                unsafe { msg_send![&*handler, performRequests: &*requests, error: &mut err] };
            if !ok.as_bool() {
                let msg = if !err.is_null() {
                    let desc: Retained<NSString> = unsafe { msg_send![err, localizedDescription] };
                    desc.to_string()
                } else {
                    "Apple Vision OCR 执行失败".into()
                };
                return Err(msg);
            }

            let mut lines = Vec::new();
            let results: Option<Retained<AnyObject>> = unsafe { msg_send![&*req, results] };
            if let Some(results) = results {
                let count: usize = unsafe { msg_send![&*results, count] };
                for i in 0..count {
                    let obs: *const AnyObject = unsafe { msg_send![&*results, objectAtIndex: i] };
                    if obs.is_null() {
                        continue;
                    }
                    let candidates: Option<Retained<AnyObject>> =
                        unsafe { msg_send![obs, topCandidates: 1usize] };
                    let Some(candidates) = candidates else {
                        continue;
                    };
                    let cand_count: usize = unsafe { msg_send![&*candidates, count] };
                    if cand_count == 0 {
                        continue;
                    }
                    let cand: *const AnyObject =
                        unsafe { msg_send![&*candidates, objectAtIndex: 0usize] };
                    if cand.is_null() {
                        continue;
                    }
                    let ns_text: Option<Retained<NSString>> = unsafe { msg_send![cand, string] };
                    let Some(ns_text) = ns_text else {
                        continue;
                    };
                    let text = ns_text.to_string().trim().to_string();
                    if text.is_empty() {
                        continue;
                    }
                    let bbox: CGRect = unsafe { msg_send![obs, boundingBox] };
                    // Vision origin is bottom-left normalized [0..1]; flip Y to top-left coordinates.
                    lines.push(OcrLine {
                        text,
                        x: bbox.origin.x.clamp(0.0, 1.0),
                        y: (1.0 - bbox.origin.y - bbox.size.height).clamp(0.0, 1.0),
                        width: bbox.size.width.clamp(0.0, 1.0),
                        height: bbox.size.height.clamp(0.0, 1.0),
                    });
                }
            }

            lines.sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| a.x.total_cmp(&b.x)));
            let text = lines
                .iter()
                .map(|l| l.text.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            Ok(OcrResult {
                text,
                lines,
                engine: "macos-vision".into(),
            })
        })
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{OcrCapability, OcrLine, OcrResult};
    use std::{
        os::windows::process::CommandExt,
        path::PathBuf,
        process::Command,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct TempFileGuard(PathBuf);
    impl Drop for TempFileGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    pub fn capability() -> OcrCapability {
        OcrCapability {
            available: true,
            engine: "windows-ocr".into(),
        }
    }

    const PS_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($WinRtTask, $ResultType) {
  $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:RHINE_OCR_IMAGE)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { throw 'Windows OCR engine unavailable for current profile languages' }
$ocr = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$w = [Math]::Max(1.0, [double]$bitmap.PixelWidth)
$h = [Math]::Max(1.0, [double]$bitmap.PixelHeight)
$lines = @()
foreach ($line in $ocr.Lines) {
  $words = $line.Words
  if (-not $words -or $words.Count -eq 0) { continue }
  $minX = [double]::PositiveInfinity
  $minY = [double]::PositiveInfinity
  $maxX = 0.0
  $maxY = 0.0
  foreach ($wd in $words) {
    $r = $wd.BoundingRect
    if ($r.X -lt $minX) { $minX = $r.X }
    if ($r.Y -lt $minY) { $minY = $r.Y }
    if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
    if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
  }
  $txt = $line.Text.Trim()
  if ($txt) {
    $lines += [pscustomobject]@{
      text = $txt
      x = [Math]::Max(0.0, [Math]::Min(1.0, $minX / $w))
      y = [Math]::Max(0.0, [Math]::Min(1.0, $minY / $h))
      width = [Math]::Max(0.0, [Math]::Min(1.0, ($maxX - $minX) / $w))
      height = [Math]::Max(0.0, [Math]::Min(1.0, ($maxY - $minY) / $h))
    }
  }
}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[pscustomobject]@{ lines = $lines } | ConvertTo-Json -Depth 4 -Compress
"#;

    pub fn recognize_png(bytes: &[u8]) -> Result<OcrResult, String> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let temp_path = std::env::temp_dir().join(format!("rhine-ocr-{stamp}.png"));
        std::fs::write(&temp_path, bytes).map_err(|e| e.to_string())?;
        let _guard = TempFileGuard(temp_path.clone());

        let output = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                PS_SCRIPT,
            ])
            .env("RHINE_OCR_IMAGE", &temp_path)
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|e| format!("无法启动系统 OCR 服务：{e}"))?;

        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if err.is_empty() {
                "Windows 离线 OCR 识别失败".into()
            } else {
                err
            });
        }

        #[derive(serde::Deserialize)]
        struct PsPayload {
            #[serde(default)]
            lines: Vec<OcrLine>,
        }
        let stdout = String::from_utf8(output.stdout).map_err(|e| e.to_string())?;
        let trimmed = stdout.trim();
        let mut lines = if trimmed.is_empty() {
            Vec::new()
        } else {
            let parsed: PsPayload =
                serde_json::from_str(trimmed).map_err(|e| format!("解析 OCR 结果失败：{e}"))?;
            parsed.lines
        };
        lines.sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| a.x.total_cmp(&b.x)));
        let text = lines
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        Ok(OcrResult {
            text,
            lines,
            engine: "windows-ocr".into(),
        })
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use super::{OcrCapability, OcrResult};

    pub fn capability() -> OcrCapability {
        OcrCapability {
            available: false,
            engine: "unsupported".into(),
        }
    }

    pub fn recognize_png(_bytes: &[u8]) -> Result<OcrResult, String> {
        Err("当前操作系统暂不支持系统离线 OCR".into())
    }
}

pub fn recognize_png(bytes: &[u8]) -> Result<OcrResult, String> {
    validate_png_bytes(bytes)?;
    platform::recognize_png(bytes)
}

#[tauri::command]
pub fn ocr_capability() -> OcrCapability {
    platform::capability()
}

#[tauri::command]
pub async fn recognize_image_text(request: tauri::ipc::Request<'_>) -> Result<OcrResult, String> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        _ => return Err("OCR 需要二进制 PNG 图像数据".into()),
    };
    tauri::async_runtime::spawn_blocking(move || recognize_png(&bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_png_or_oversized_inputs() {
        assert!(validate_png_bytes(b"not-a-png").is_err());
        let too_big = vec![0u8; MAX_OCR_PNG_BYTES + 1];
        assert!(validate_png_bytes(&too_big).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_vision_runs_on_blank_png_without_panicking() {
        // Minimal valid 16x16 grayscale white PNG.
        fn make_blank_png_16x16() -> Vec<u8> {
            fn crc32(data: &[u8]) -> u32 {
                let mut crc = 0xffff_ffffu32;
                for &b in data {
                    crc ^= u32::from(b);
                    for _ in 0..8 {
                        crc = if crc & 1 != 0 {
                            (crc >> 1) ^ 0xedb8_8320
                        } else {
                            crc >> 1
                        };
                    }
                }
                !crc
            }
            fn adler32(data: &[u8]) -> u32 {
                let (mut a, mut b) = (1u32, 0u32);
                for &x in data {
                    a = (a + u32::from(x)) % 65521;
                    b = (b + a) % 65521;
                }
                (b << 16) | a
            }
            fn push_chunk(out: &mut Vec<u8>, tag: &[u8; 4], body: &[u8]) {
                out.extend_from_slice(&(body.len() as u32).to_be_bytes());
                out.extend_from_slice(tag);
                out.extend_from_slice(body);
                let mut crc_input = Vec::with_capacity(4 + body.len());
                crc_input.extend_from_slice(tag);
                crc_input.extend_from_slice(body);
                out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
            }

            let mut out = PNG_MAGIC.to_vec();
            let mut ihdr = Vec::with_capacity(13);
            ihdr.extend_from_slice(&16u32.to_be_bytes());
            ihdr.extend_from_slice(&16u32.to_be_bytes());
            ihdr.extend_from_slice(&[8, 0, 0, 0, 0]);
            push_chunk(&mut out, b"IHDR", &ihdr);

            let mut raw = Vec::with_capacity(16 * 17);
            for _ in 0..16 {
                raw.push(0); // filter none
                raw.extend(std::iter::repeat_n(255u8, 16));
            }
            let mut idat = vec![0x78, 0x01, 0x01];
            let len = raw.len() as u16;
            idat.extend_from_slice(&len.to_le_bytes());
            idat.extend_from_slice(&(!len).to_le_bytes());
            idat.extend_from_slice(&raw);
            idat.extend_from_slice(&adler32(&raw).to_be_bytes());
            push_chunk(&mut out, b"IDAT", &idat);
            push_chunk(&mut out, b"IEND", &[]);
            out
        }

        let png = make_blank_png_16x16();
        let cap = ocr_capability();
        assert!(cap.available);
        assert_eq!(cap.engine, "macos-vision");
        let res = recognize_png(&png).unwrap();
        assert_eq!(res.engine, "macos-vision");
    }
}

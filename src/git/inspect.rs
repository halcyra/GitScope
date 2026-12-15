use super::{Result, image::snapshot};
use pkcs12::{authenticated_safe::AuthenticatedSafe, pfx::Pfx};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::{Cursor, Read},
    thread,
};
use x509_cert::{
    Certificate,
    der::{Decode, DecodePem},
};

fn extension(path: &str) -> String {
    path.rsplit_once('.')
        .map_or_else(String::new, |(_, ext)| ext.to_ascii_lowercase())
}
pub(super) fn protected(path: &str) -> bool {
    matches!(
        extension(path).as_str(),
        "p12" | "pfx" | "pk8" | "key" | "der" | "pem" | "cer" | "crt" | "jks" | "keystore"
    )
}

fn algorithm(oid: String) -> String {
    match oid.as_str() {
        "1.2.840.113549.1.1.1" => "RSA",
        "1.2.840.10045.2.1" => "EC",
        "1.2.840.113549.1.1.11" => "SHA-256 / RSA",
        "1.2.840.10045.4.3.2" => "ECDSA / SHA-256",
        "1.3.14.3.2.26" => "SHA-1",
        "2.16.840.1.101.3.4.2.1" => "SHA-256",
        "2.16.840.1.101.3.4.2.2" => "SHA-384",
        "2.16.840.1.101.3.4.2.3" => "SHA-512",
        _ => return oid,
    }
    .to_owned()
}

// Decode only public fields. Never import a key, request a password, or send
// the bytes of an unknown ASN.1 object to the WebView.
fn certificate(data: &[u8], ext: &str) -> Value {
    if matches!(ext, "p12" | "pfx") {
        if let Ok(pfx) = Pfx::from_der(data) {
            let count = AuthenticatedSafe::from_der(pfx.auth_safe.content.value())
                .ok()
                .map(|s| s.len());
            let mac = pfx
                .mac_data
                .map(|m| algorithm(m.mac.algorithm.oid.to_string()));
            return json!({"format":"PKCS #12 v3","sections":count,"mac":mac,"private":true});
        }
    } else if let Ok(cert) = Certificate::from_der(data).or_else(|_| Certificate::from_pem(data)) {
        let t = cert.tbs_certificate;
        return json!({"format":"X.509","subject":t.subject.to_string(),"issuer":t.issuer.to_string(),
            "serial":t.serial_number.to_string(),"start":t.validity.not_before.to_string(),
            "end":t.validity.not_after.to_string(),
            "key":algorithm(t.subject_public_key_info.algorithm.oid.to_string()),
            "signature":algorithm(cert.signature_algorithm.oid.to_string())});
    }
    json!({"format":ext.to_ascii_uppercase(),"private":true})
}

fn text_sample(reader: impl Read) -> Option<String> {
    const LIMIT: u64 = 64 * 1024;
    let mut bytes = Vec::new();
    reader.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    if bytes.len() > LIMIT as usize {
        text.push('…');
    }
    Some(text)
}

fn details(data: &[u8], path: &str) -> Value {
    let ext = extension(path);
    if protected(path) {
        return certificate(data, &ext);
    }
    match ext.as_str() {
        "gzip" | "gz" => {
            json!({"format":"Gzip","sample":text_sample(flate2::read::MultiGzDecoder::new(data))})
        }
        "br" => {
            json!({"format":"Brotli","sample":text_sample(brotli_decompressor::Decompressor::new(data,4096))})
        }
        "zip" | "jar" | "apk" | "aar" => {
            if let Ok(archive) = zip::ZipArchive::new(Cursor::new(data)) {
                let names = archive
                    .file_names()
                    .take(120)
                    .map(|s| s.chars().take(240).collect::<String>())
                    .collect::<Vec<_>>();
                return json!({"format":ext.to_ascii_uppercase(),"entries":archive.len(),"sample":names.join("\n")});
            }
            json!({"format":"ZIP","invalid":true})
        }
        "ts" if data.len() >= 376 && data.chunks_exact(188).take(8).all(|p| p[0] == 0x47) => {
            let packets = data.chunks_exact(188);
            let count = packets.len();
            let ids = packets
                .map(|p| u16::from_be_bytes([p[1] & 31, p[2]]))
                .collect::<std::collections::BTreeSet<_>>();
            let pids = ids
                .iter()
                .take(32)
                .map(|v| format!("0x{v:04X}"))
                .collect::<Vec<_>>();
            json!({"format":"MPEG-TS","packets":count,"pids":pids.join(", ")})
        }
        "ts" if !data.contains(&0) && std::str::from_utf8(data).is_ok() => {
            json!({"format":"TypeScript","text":true})
        }
        "xml" if data.len() <= 512 * 1024 => {
            json!({"format":"Android XML","xml":std::str::from_utf8(data).ok()})
        }
        _ => json!({"format":if ext.is_empty(){"Binary".into()}else{ext.to_ascii_uppercase()}}),
    }
}

fn version(req: &Value, before: bool) -> Result<Value> {
    let data = snapshot(req, before)?;
    let mut info = details(&data, req["file"].as_str().unwrap_or_default());
    info["bytes"] = json!(data.len());
    info["sha256"] = json!(format!("{:x}", Sha256::digest(&data)));
    Ok(info)
}
pub(super) fn describe(req: &Value) -> Result<Value> {
    let (before, after) = thread::scope(|scope| {
        let old = (req["kind"] != "new" && req["extra"] != true)
            .then(|| scope.spawn(|| version(req, true)));
        let new = version(req, false).ok();
        (old.and_then(|h| h.join().ok()?.ok()), new)
    });
    if before.is_none() && after.is_none() {
        return Err("Preview unavailable".into());
    }
    Ok(json!({"before":before,"after":after}))
}

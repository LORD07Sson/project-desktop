use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::ipc::{Channel, Response};

const STATIONS: [(&str, &str); 8] = [
    ("lofihiphop", "https://stream.zeno.fm/0r0xa792kwzuv"),
    ("lautlofi", "https://lofi.stream.laut.fm/lofi"),
    ("chillhop", "https://streams.fluxfm.de/Chillhop/mp3-128/audio/"),
    ("ilovechill", "https://streams.ilovemusic.de/iloveradio17.mp3"),
    ("lofimusic", "https://stream.zeno.fm/f3wvbbqmdg8uv"),
    ("neverland", "https://stream.zeno.fm/oaqigxpfjzqvv"),
    ("jpcitypop", "https://play.streamafrica.net/japancitypop"),
    ("nightwave", "https://radio.plaza.one/mp3"),
];
const STALL: Duration = Duration::from_secs(20);
const AGENT: &str = concat!("ProjectDesktop/", env!("CARGO_PKG_VERSION"));

static CURRENT: AtomicU64 = AtomicU64::new(0);

pub fn stop(token: u64) {
    let _ = CURRENT.compare_exchange(token, 0, Ordering::SeqCst, Ordering::SeqCst);
}

pub async fn relay(client: &reqwest::Client, station: &str, token: u64, on_chunk: Channel<Response>) -> Result<(), String> {
    let (_, url) = STATIONS.into_iter().find(|(id, _)| *id == station).ok_or("unknown station")?;
    CURRENT.store(token, Ordering::SeqCst);
    let mut resp = tokio::time::timeout(STALL, client.get(url).header(reqwest::header::USER_AGENT, AGENT).send())
        .await
        .map_err(|_| "timeout".to_string())?
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    while CURRENT.load(Ordering::SeqCst) == token {
        let chunk = tokio::time::timeout(STALL, resp.chunk())
            .await
            .map_err(|_| "timeout".to_string())?
            .map_err(|e| e.to_string())?;
        let Some(chunk) = chunk else { break };
        on_chunk.send(Response::new(chunk.to_vec())).map_err(|e| e.to_string())?;
    }
    Ok(())
}

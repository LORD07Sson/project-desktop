use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::ipc::{Channel, Response};

const JAPAN_CITY_POP: &str = "https://play.streamafrica.net/japancitypop";
const STALL: Duration = Duration::from_secs(20);

static CURRENT: AtomicU64 = AtomicU64::new(0);

pub fn stop(token: u64) {
    let _ = CURRENT.compare_exchange(token, 0, Ordering::SeqCst, Ordering::SeqCst);
}

pub async fn relay(client: &reqwest::Client, station: &str, token: u64, on_chunk: Channel<Response>) -> Result<(), String> {
    let url = match station {
        "jpcitypop" => JAPAN_CITY_POP,
        _ => return Err("unknown station".into()),
    };
    CURRENT.store(token, Ordering::SeqCst);
    let mut resp = tokio::time::timeout(STALL, client.get(url).send())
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

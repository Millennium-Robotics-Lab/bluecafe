//! The loopback client never receives a webview URL or direct file access.
//! The editor claims each request and executes it through its live Session.
use crate::pack::{read, reject_links, strict_json};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, RecvTimeoutError, Sender},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_PENDING: usize = 16;
const MAX_HEADER: usize = 8192;
const MAX_BODY: usize = 1 << 20;
const MAX_RESULT: usize = 32 << 20;
const MAX_WAIT_MS: u64 = 30_000;
const IO_TIMEOUT: Duration = Duration::from_secs(5);

struct Pending {
    reply: Sender<Value>,
    socket: TcpStream,
    deadline: u64,
    claimed: bool,
}

#[derive(Default)]
struct Editor {
    ready: bool,
    pending: HashMap<String, Pending>,
}

struct Server {
    address: SocketAddr,
    authorization: String,
    editor: Mutex<Editor>,
    emit: Box<dyn Fn(Value) -> bool + Send + Sync>,
    stopped: AtomicBool,
    workers: AtomicUsize,
}

pub struct Bridge {
    server: Arc<Server>,
    discovery: PathBuf,
}

impl Bridge {
    pub fn new(
        data: &Path,
        emit: impl Fn(Value) -> bool + Send + Sync + 'static,
    ) -> Result<Self, String> {
        reject_links(data)?;
        fs::create_dir_all(data).map_err(|e| e.to_string())?;
        let discovery = data.join("agent.json");
        reject_links(&discovery)?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
        let address = listener.local_addr().map_err(|e| e.to_string())?;
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let server = Arc::new(Server {
            address,
            authorization: format!("Bearer {token}"),
            editor: Mutex::default(),
            emit: Box::new(emit),
            stopped: AtomicBool::new(false),
            workers: AtomicUsize::new(0),
        });
        let worker = Arc::clone(&server);
        thread::Builder::new()
            .name("bluecafe-agent".into())
            .spawn(move || worker.accept(listener))
            .map_err(|e| e.to_string())?;
        let bridge = Self { server, discovery };
        let record = json!({"port": address.port(), "token": token});
        publish(&bridge.discovery, &record)
            .map_err(|e| format!("Cannot publish local agent: {e}"))?;
        Ok(bridge)
    }

    /// Dropping pending senders releases all waiters when the editor reloads.
    pub fn ready(&self, ready: bool) {
        let mut editor = self.server.editor.lock().unwrap();
        editor.ready = ready && !self.server.stopped.load(Ordering::Acquire);
        if !editor.ready {
            editor.pending.clear();
        }
    }

    /// Authorize at most one execution, immediately before dispatch. An abandoned
    /// client waiting behind a long capture must not make a delayed edit.
    pub fn claim(&self, id: &str) -> bool {
        let mut editor = self.server.editor.lock().unwrap();
        let Some(request) = editor.pending.get_mut(id) else {
            return false;
        };
        if request.claimed {
            return false;
        }
        if request.deadline <= now_ms() || !client_waiting(&request.socket) {
            editor.pending.remove(id);
            return false;
        }
        request.claimed = true;
        true
    }

    pub fn reply(&self, id: &str, result: Value) {
        let mut editor = self.server.editor.lock().unwrap();
        if editor.pending.get(id).is_some_and(|p| p.claimed)
            && let Some(request) = editor.pending.remove(id)
        {
            let _ = request.reply.send(result);
        }
    }

    pub fn shutdown(&self) {
        if self.server.stopped.swap(true, Ordering::AcqRel) {
            return;
        }
        self.ready(false);
        // Wake the accept thread without keeping a timer running while idle.
        let _ = TcpStream::connect_timeout(&self.server.address, Duration::from_millis(200));
        if let Ok(bytes) = read(&self.discovery, 1024)
            && let Ok(record) = strict_json(&bytes)
            && record["token"].as_str() == self.server.authorization.strip_prefix("Bearer ")
        {
            let _ = fs::remove_file(&self.discovery);
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn publish(path: &Path, record: &Value) -> io::Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(windows)]
    owner_only(tmp.path())?;
    serde_json::to_writer(&mut tmp, record)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

#[cfg(windows)]
fn owner_only(path: &Path) -> io::Result<()> {
    use std::{os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::{
            Authorization::{
                ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, SetFileSecurityW,
        },
    };
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // Protect the DACL against inheritance and grant full control to the owner only.
    let policy: Vec<u16> = "D:P(A;;FA;;;OW)\0".encode_utf16().collect();
    let mut descriptor = ptr::null_mut();
    // SAFETY: both UTF-16 buffers are NUL terminated and live through the calls.
    // The converter allocates a descriptor on success, freed once with LocalFree.
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            policy.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            ptr::null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let ok = SetFileSecurityW(
            path.as_ptr(),
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            descriptor,
        );
        let result = if ok == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        };
        LocalFree(descriptor);
        result
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn client_waiting(socket: &TcpStream) -> bool {
    matches!(socket.peek(&mut [0]), Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut))
}

#[derive(Debug, Clone, Copy)]
struct Failure(u16, &'static str);
const INVALID: Failure = Failure(400, "INVALID_REQUEST");
const DENIED: Failure = Failure(403, "UNAUTHORIZED");
const EXPIRED: Failure = Failure(408, "EXPIRED");
const TOO_LARGE: Failure = Failure(413, "MESSAGE_LIMIT");
const BUSY: Failure = Failure(429, "BUSY");
const CLOSED: Failure = Failure(503, "EDITOR_CLOSED");

impl Server {
    fn accept(self: Arc<Self>, listener: TcpListener) {
        for stream in listener.incoming() {
            if self.stopped.load(Ordering::Acquire) {
                break;
            }
            let Ok(mut stream) = stream else { break };
            let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
            // Reserve a few handlers for new connections even when dispatch is full.
            if self.workers.load(Ordering::Acquire) >= MAX_PENDING + 4 {
                respond(&mut stream, Err(BUSY));
                continue;
            }
            let server = Arc::clone(&self);
            self.workers.fetch_add(1, Ordering::AcqRel);
            if thread::Builder::new()
                .spawn(move || {
                    let result = server.handle(&mut stream);
                    respond(&mut stream, result);
                    server.workers.fetch_sub(1, Ordering::AcqRel);
                })
                .is_err()
            {
                self.workers.fetch_sub(1, Ordering::AcqRel);
            }
        }
    }

    fn handle(&self, socket: &mut TcpStream) -> Result<Value, Failure> {
        let command = read_command(socket, self.address, &self.authorization)?;
        let now = now_ms();
        let limit = now + MAX_WAIT_MS;
        let deadline = match command.get("deadline") {
            None => limit,
            Some(n) => n.as_u64().ok_or(INVALID)?.min(limit),
        };
        if deadline <= now {
            return Err(EXPIRED);
        }
        socket
            .set_read_timeout(Some(Duration::from_millis(1)))
            .map_err(|_| CLOSED)?;
        let id = Uuid::new_v4().to_string();
        let (reply, receiver) = mpsc::channel();
        {
            let mut editor = self.editor.lock().unwrap();
            if !editor.ready {
                return Err(Failure(503, "NO_EDITOR"));
            }
            if editor.pending.len() >= MAX_PENDING {
                return Err(BUSY);
            }
            editor.pending.insert(
                id.clone(),
                Pending {
                    reply,
                    deadline,
                    claimed: false,
                    socket: socket.try_clone().map_err(|_| CLOSED)?,
                },
            );
        }
        let result = if (self.emit)(json!({ "id": id, "command": command, "deadline": deadline })) {
            let wait_ms = deadline.saturating_sub(now_ms()).min(MAX_WAIT_MS);
            receiver
                .recv_timeout(Duration::from_millis(wait_ms))
                .map_err(|e| match e {
                    RecvTimeoutError::Disconnected => CLOSED,
                    RecvTimeoutError::Timeout => EXPIRED,
                })
        } else {
            Err(CLOSED)
        };
        self.editor.lock().unwrap().pending.remove(&id);
        if now_ms() >= deadline {
            Err(EXPIRED)
        } else {
            result
        }
    }
}

fn read_command(socket: &mut TcpStream, addr: SocketAddr, auth: &str) -> Result<Value, Failure> {
    let until = Instant::now() + IO_TIMEOUT;
    let mut read = |buf: &mut [u8]| {
        let left = until
            .checked_duration_since(Instant::now())
            .ok_or(EXPIRED)?;
        socket.set_read_timeout(Some(left)).map_err(|_| EXPIRED)?;
        match socket.read(buf) {
            Ok(0) => Err(INVALID),
            Ok(n) => Ok(n),
            Err(_) => Err(EXPIRED),
        }
    };
    let mut buf = [0; MAX_HEADER];
    let mut pos = 0;
    let (offset, length) = loop {
        if pos == buf.len() {
            return Err(TOO_LARGE);
        }
        let old = pos;
        pos += read(&mut buf[pos..])?;
        if !buf[old.saturating_sub(3)..pos]
            .windows(4)
            .any(|w| w == b"\r\n\r\n")
        {
            continue;
        }
        let mut headers = [httparse::EMPTY_HEADER; 48];
        let mut req = httparse::Request::new(&mut headers);
        let httparse::Status::Complete(offset) = req.parse(&buf[..pos]).map_err(|_| INVALID)?
        else {
            return Err(INVALID);
        };
        let mut host = false;
        let mut authorized = false;
        let mut length = None;
        if req.method != Some("POST") || req.path != Some("/command") || req.version != Some(1) {
            return Err(DENIED);
        }
        for header in req.headers.iter() {
            match header.name.to_ascii_lowercase().as_str() {
                "origin" | "sec-fetch-site" | "transfer-encoding" => return Err(DENIED),
                "host" => {
                    if host || header.value != addr.to_string().as_bytes() {
                        return Err(DENIED);
                    }
                    host = true;
                }
                "authorization" => {
                    if authorized || header.value != auth.as_bytes() {
                        return Err(DENIED);
                    }
                    authorized = true;
                }
                "content-length" => {
                    if length.is_some() || !header.value.iter().all(u8::is_ascii_digit) {
                        return Err(INVALID);
                    }
                    length = Some(
                        std::str::from_utf8(header.value)
                            .map_err(|_| INVALID)?
                            .parse::<usize>()
                            .map_err(|_| INVALID)?,
                    );
                }
                _ => {}
            }
        }
        if !host || !authorized {
            return Err(DENIED);
        }
        break (offset, length.ok_or(INVALID)?);
    };
    if length > MAX_BODY {
        return Err(TOO_LARGE);
    }
    let mut body = buf[offset..pos].to_vec();
    if body.len() > length {
        return Err(INVALID);
    }
    let mut filled = body.len();
    body.resize(length, 0);
    while filled < length {
        filled += read(&mut body[filled..])?;
    }
    let cmd = strict_json(&body).map_err(|_| INVALID)?;
    if !cmd["op"].is_string() {
        return Err(INVALID);
    }
    // Preserve the portable integer grammar before Tauri reserializes JSON.
    for layout in [&cmd["layout"], &cmd["layout"]["layout"]] {
        if layout.get("version").is_some_and(|n| !n.is_i64())
            || layout["instances"]
                .as_array()
                .is_some_and(|items| items.iter().any(|i| !i["quarterTurns"].is_i64()))
        {
            return Err(INVALID);
        }
    }
    Ok(cmd)
}

fn respond(socket: &mut TcpStream, result: Result<Value, Failure>) {
    let (status, bytes) = match result.and_then(|value| {
        let bytes = serde_json::to_vec(&value).map_err(|_| INVALID)?;
        if bytes.len() > MAX_RESULT {
            Err(TOO_LARGE)
        } else {
            Ok(bytes)
        }
    }) {
        Ok(bytes) => (200, bytes),
        Err(Failure(status, code)) => (
            status,
            json!({"success":false,"code":code})
                .to_string()
                .into_bytes(),
        ),
    };
    let head = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        if status == 200 { "OK" } else { "Error" },
        bytes.len()
    );
    let _ = socket
        .write_all(head.as_bytes())
        .and_then(|_| socket.write_all(&bytes));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::Receiver;
    use tempfile::{TempDir, tempdir};

    struct Fixture {
        bridge: Bridge,
        events: Receiver<Value>,
        _dir: TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempdir().unwrap();
            let (sender, events) = mpsc::channel();
            let bridge = Bridge::new(&dir.path().canonicalize().unwrap(), move |msg| {
                sender.send(msg).is_ok()
            })
            .unwrap();
            Self {
                bridge,
                events,
                _dir: dir,
            }
        }

        fn send(&self, body: &str, extra: &str, auth: &str, len: usize) -> TcpStream {
            let addr = self.bridge.server.address;
            let mut stream = TcpStream::connect(addr).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            write!(stream, "POST /command HTTP/1.1\r\nHost: {addr}\r\nAuthorization: {auth}\r\n{extra}Content-Length: {len}\r\n\r\n{body}").unwrap();
            stream
        }

        fn post(&self, body: &str) -> TcpStream {
            self.send(body, "", &self.bridge.server.authorization, body.len())
        }

        fn event(&self) -> Value {
            self.events.recv_timeout(Duration::from_secs(3)).unwrap()
        }
    }

    fn response(mut stream: TcpStream, status: u16) -> Value {
        let mut wire = String::new();
        stream.read_to_string(&mut wire).unwrap();
        let (head, body) = wire.split_once("\r\n\r\n").unwrap();
        assert!(
            head.starts_with(&format!("HTTP/1.1 {status} ")),
            "{head} {body}"
        );
        assert!(head.contains("Cache-Control: no-store"));
        strict_json(body.as_bytes()).unwrap()
    }

    #[test]
    fn publishes_private_discovery_and_rejects_credentials_or_origins() {
        let client = Fixture::new();
        let file = &client.bridge.discovery;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        let data = strict_json(&fs::read(file).unwrap()).unwrap();
        assert_eq!(data["port"], client.bridge.server.address.port());
        assert_eq!(data["token"].as_str().unwrap().len(), 64);
        assert!(client.bridge.server.address.ip().is_loopback());
        response(client.send("", "", "Bearer wrong", 0), 403);
        for header in [
            "Origin: https://invalid.example\r\n",
            "Origin: null\r\n",
            "Sec-Fetch-Site: cross-site\r\n",
            "Transfer-Encoding: chunked\r\n",
            "Authorization: ignored\r\n",
            "Host: another.example\r\n",
        ] {
            response(
                client.send("", header, &client.bridge.server.authorization, 0),
                403,
            );
        }
        assert!(client.events.try_recv().is_err());
        client.bridge.shutdown();
        assert!(!file.exists());
    }

    #[test]
    fn rejects_malformed_expired_and_excessive_payloads_before_dispatch() {
        let client = Fixture::new();
        let auth = &client.bridge.server.authorization;
        response(client.send("", "", auth, MAX_BODY + 1), 413);
        response(client.send("", "Content-Length: 0\r\n", auth, 0), 400);
        for body in [
            "{}",
            r#"{"op":"place","op":"save"}"#,
            r#"{"op":"place","x":1e1000}"#,
            r#"{"op":"import","layout":{"version":2.0}}"#,
            r#"{"op":"import","layout":{"instances":[{"quarterTurns":1e0}]}}"#,
            r#"{"op":"save","deadline":"later"}"#,
        ] {
            response(client.post(body), 400);
        }
        response(client.post(r#"{"op":"delete","deadline":1}"#), 408);
        assert_eq!(
            response(client.post(r#"{"op":"status"}"#), 503)["code"],
            "NO_EDITOR"
        );
        assert!(client.events.try_recv().is_err());
    }

    #[test]
    fn only_claimed_requests_receive_their_own_replies_once() {
        let client = Fixture::new();
        client.bridge.ready(true);
        let cmd = json!({"op":"place","expectedRevision":5,"furnitureId":"7","x":0,"z":0});
        let socket = client.post(&cmd.to_string());
        let event = client.event();
        assert_eq!(event["command"], cmd);
        assert!(event["deadline"].as_u64().unwrap() <= now_ms() + MAX_WAIT_MS);
        let id = event["id"].as_str().unwrap();
        client.bridge.reply(id, json!({"success":true}));
        assert!(client.bridge.claim(id));
        assert!(!client.bridge.claim(id));
        let stale = json!({"success":false,"code":"REVISION_CONFLICT","revision":6});
        client.bridge.reply(id, stale.clone());
        client.bridge.reply(id, json!({"success":true}));
        assert_eq!(response(socket, 200), stale);
        assert!(!client.bridge.claim(id));
    }

    #[test]
    fn abandoned_or_timed_out_requests_cannot_commit() {
        let client = Fixture::new();
        client.bridge.ready(true);
        let socket = client.post(r#"{"op":"save"}"#);
        let event = client.event();
        drop(socket);
        assert!(!client.bridge.claim(event["id"].as_str().unwrap()));
        let socket = client.post(&json!({"op":"save","deadline":now_ms() + 250}).to_string());
        let event = client.event();
        response(socket, 408);
        assert!(!client.bridge.claim(event["id"].as_str().unwrap()));
    }

    #[test]
    fn caps_inflight_commands_and_clears_pending_on_editor_reload() {
        let client = Fixture::new();
        client.bridge.ready(true);
        let mut pending = vec![];
        for _ in 0..MAX_PENDING {
            pending.push((client.post(r#"{"op":"inspect"}"#), client.event()));
        }
        response(client.post(r#"{"op":"inspect"}"#), 429);
        client.bridge.ready(false);
        client.bridge.ready(true);
        for (stream, event) in pending {
            assert!(!client.bridge.claim(event["id"].as_str().unwrap()));
            assert_eq!(response(stream, 503)["code"], "EDITOR_CLOSED");
        }
    }

    #[test]
    fn stale_shutdown_keeps_new_discovery() {
        let client = Fixture::new();
        let path = &client.bridge.discovery;
        fs::write(path, r#"{"token":"replacement"}"#).unwrap();
        client.bridge.shutdown();
        assert!(path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn never_replaces_symlinked_credentials() {
        use std::os::unix::fs::symlink;
        let dir = tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap();
        fs::write(path.join("original"), "original").unwrap();
        symlink(path.join("original"), path.join("agent.json")).unwrap();
        assert!(Bridge::new(&path, |_| true).is_err());
        assert_eq!(
            fs::read_to_string(path.join("original")).unwrap(),
            "original"
        );
    }
}

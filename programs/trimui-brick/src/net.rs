//! The applet worker's `http` node transport: HTTPS to the hosts the applet
//! declares (`applet.hosts`, passed as `--allow-host`), one thread per
//! request. TLS is rustls with Mozilla's roots compiled in: the Brick has no CA
//! bundle, and its curl/OpenSSL are from 2017. Redirects are not followed, so
//! a request never leaves the listed hosts.
use pocket_linux_worker::{Call, Exchange, Failure, Request, Response};
use std::{collections::BTreeMap, io::Read};

/// Whether `url` is `https://` to one of `hosts` (any case, port 443 or none,
/// no user info).
pub fn admitted(hosts: &[String], url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return false;
    }
    let host = match authority.rsplit_once(':') {
        Some((host, "443")) => host,
        Some(_) => return false,
        None => authority,
    };
    hosts.iter().any(|listed| listed.eq_ignore_ascii_case(host))
}

/// Headers the transport derives itself: a worker setting them could reach
/// another site on an allowed address (`host`) or desynchronize the framing.
const TRANSPORT_HEADERS: &[&str] = &[
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "te",
    "upgrade",
    "proxy-authorization",
    "proxy-connection",
];

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).build()
}

fn failure(reached: bool, message: impl ToString) -> Failure {
    Failure {
        reached,
        message: message.to_string(),
    }
}

/// Performs `request`; any status is a response. A body over the request's
/// `max_bytes` is a failure, not a truncated response.
fn fetch(agent: &ureq::Agent, request: &Request) -> Result<Response, Failure> {
    let mut call = agent
        .request(&request.method, &request.url)
        .timeout(request.timeout);
    for (name, value) in &request.headers {
        if !TRANSPORT_HEADERS.contains(&name.to_ascii_lowercase().as_str()) {
            call = call.set(name, value);
        }
    }
    let sent = if request.body.is_empty() {
        call.call()
    } else {
        call.send_bytes(&request.body)
    };
    let response = match sent {
        Ok(response) | Err(ureq::Error::Status(_, response)) => response,
        Err(ureq::Error::Transport(transport)) => {
            // the request surely did not reach a server before it connected
            let reached = !matches!(
                transport.kind(),
                ureq::ErrorKind::Dns
                    | ureq::ErrorKind::ConnectionFailed
                    | ureq::ErrorKind::InvalidUrl
            );
            return Err(failure(reached, transport));
        }
    };
    let status = response.status();
    let headers: BTreeMap<String, String> = response
        .headers_names()
        .into_iter()
        .filter_map(|name| {
            let value = response.header(&name)?.to_string();
            Some((name.to_ascii_lowercase(), value))
        })
        .collect();
    let mut body = Vec::new();
    response
        .into_reader()
        .take(request.max_bytes as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|e| failure(true, e))?;
    if body.len() > request.max_bytes {
        return Err(failure(
            true,
            format!("response exceeds {} bytes", request.max_bytes),
        ));
    }
    Ok(Response {
        status,
        headers,
        body,
    })
}

/// The program's `Exchange`.
pub struct Https {
    hosts: Vec<String>,
    agent: ureq::Agent,
}
impl Https {
    pub fn new(hosts: Vec<String>) -> Self {
        Self {
            hosts,
            agent: agent(),
        }
    }
}
impl Exchange for Https {
    fn admits(&self, request: &Request) -> bool {
        admitted(&self.hosts, &request.url)
    }
    fn start(&self, call: Call) {
        let agent = self.agent.clone();
        std::thread::spawn(move || {
            let answer = fetch(&agent, call.request());
            call.answer(answer);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pocket_linux_worker::Request;
    use std::{
        collections::BTreeMap,
        io::{Read, Write},
        net::TcpListener,
        time::Duration,
    };
    #[test]
    fn only_https_to_listed_hosts_is_admitted() {
        let hosts = ["hacker-news.firebaseio.com".to_string()];
        assert!(admitted(&hosts, "https://hacker-news.firebaseio.com/v0/x"));
        assert!(admitted(&hosts, "https://HACKER-NEWS.firebaseio.com:443/"));
        assert!(!admitted(&hosts, "http://hacker-news.firebaseio.com/v0/x"));
        assert!(!admitted(&hosts, "https://companion.pocket/images/x"));
        assert!(!admitted(
            &hosts,
            "https://evil.com/?h=hacker-news.firebaseio.com"
        ));
        assert!(!admitted(
            &hosts,
            "https://hacker-news.firebaseio.com:8443/"
        ));
        assert!(!admitted(&hosts, "https://x@hacker-news.firebaseio.com/"));
    }
    /// One HTTP exchange on a local port: answers `response` to the first request.
    fn serve(response: &'static str) -> String {
        serve_seen(response).0
    }
    /// The same, also handing back the request head the server received.
    fn serve_seen(response: &'static str) -> (String, std::sync::mpsc::Receiver<String>) {
        let (seen_tx, seen_rx) = std::sync::mpsc::channel();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            let mut byte = [0u8; 1];
            while !seen.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap() == 1 {
                seen.push(byte[0]);
            }
            let _ = seen_tx.send(String::from_utf8_lossy(&seen).into_owned());
            stream.write_all(response.as_bytes()).unwrap();
        });
        (format!("http://127.0.0.1:{port}/x"), seen_rx)
    }
    #[test]
    fn the_worker_cannot_choose_the_host_header() {
        let (url, seen) = serve_seen("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        let port = url
            .split(':')
            .nth(2)
            .unwrap()
            .split('/')
            .next()
            .unwrap()
            .to_string();
        let mut request = get(url, 100);
        request.headers.insert("host".into(), "evil.example".into());
        request.headers.insert("x-ok".into(), "kept".into());
        fetch(&agent(), &request).unwrap();
        let head = seen.recv().unwrap().to_ascii_lowercase();
        assert!(!head.contains("evil.example"), "{head}");
        assert!(head.contains(&format!("host: 127.0.0.1:{port}")), "{head}");
        assert!(head.contains("x-ok: kept"), "{head}");
    }
    fn get(url: String, max_bytes: usize) -> Request {
        Request {
            url,
            method: "GET".into(),
            headers: BTreeMap::new(),
            body: Vec::new(),
            timeout: Duration::from_secs(5),
            max_bytes,
        }
    }
    #[test]
    fn fetch_returns_status_headers_and_body() {
        let url = serve("HTTP/1.1 404 Not Found\r\nContent-Length: 5\r\nX-Test: a\r\n\r\nnope!");
        let response = fetch(&agent(), &get(url, 1000)).unwrap();
        assert_eq!(response.status, 404);
        assert_eq!(
            response.headers.get("x-test").map(String::as_str),
            Some("a")
        );
        assert_eq!(response.body, b"nope!");
    }
    #[test]
    fn fetch_refuses_a_body_over_max_bytes() {
        let url = serve("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n0123456789");
        let failure = fetch(&agent(), &get(url, 4)).unwrap_err();
        assert!(failure.reached, "{failure:?}");
    }
}

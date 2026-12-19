use std::time::Duration;

use reqwest::header::CONTENT_LENGTH;
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};

// Always a real DuckDuckGo Android app User-Agent: the app's legacy format, which carries `DuckDuckGo/5`.
const USER_AGENT: &str = "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.86 Mobile DuckDuckGo/5 Safari/537.36";

#[derive(Clone)]
pub struct Ddg {
    http: Client,
    base: Url,
}

#[derive(Debug, thiserror::Error)]
pub enum DdgError {
    #[error("ddg returned {0}")]
    Status(StatusCode),
    #[error("ddg unreachable: {0}")]
    Transport(#[from] reqwest::Error),
}

#[derive(Serialize, Deserialize)]
pub struct Account {
    pub access_token: String,
    pub email: String,
    pub username: String,
}

#[derive(Deserialize)]
struct LoginReply {
    token: String,
}

#[derive(Deserialize)]
struct Dashboard {
    user: Account,
}

#[derive(Deserialize)]
struct Address {
    address: String,
}

#[derive(Deserialize)]
struct Status {
    active: bool,
}

impl Ddg {
    pub fn new(base: Url) -> Self {
        let http = Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client");
        Self { http, base }
    }

    pub async fn login_link(&self, username: &str) -> Result<(), DdgError> {
        self.send(self.get("auth/loginlink", &[("user", username)]))
            .await
            .map(drop)
    }

    pub async fn login(&self, username: &str, otp: &str) -> Result<Account, DdgError> {
        let otp = otp.split_whitespace().collect::<Vec<_>>().join(" ");
        let session: LoginReply = self
            .send(self.get("auth/login", &[("otp", &otp), ("user", username)]))
            .await?
            .json()
            .await?;
        let dashboard: Dashboard = self
            .send(self.get("email/dashboard", &[]).bearer_auth(session.token))
            .await?
            .json()
            .await?;
        Ok(dashboard.user)
    }

    pub async fn generate(&self, token: &str) -> Result<String, DdgError> {
        let reply: Address = self
            .send(
                self.request(Method::POST, "email/addresses", &[])
                    .bearer_auth(token)
                    .header(CONTENT_LENGTH, 0),
            )
            .await?
            .json()
            .await?;
        Ok(reply.address)
    }

    // Turns forwarding on or off and returns DuckDuckGo's answer. None: not an address of this account.
    pub async fn set_active(
        &self,
        token: &str,
        address: &str,
        active: bool,
    ) -> Result<Option<bool>, DdgError> {
        let active = if active { "true" } else { "false" };
        let req = self
            .request(
                Method::PUT,
                "email/addresses",
                &[("address", address), ("active", active)],
            )
            .bearer_auth(token);
        match self.send(req).await {
            Ok(r) => Ok(Some(r.json::<Status>().await?.active)),
            Err(DdgError::Status(StatusCode::NOT_FOUND)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn get(&self, path: &str, query: &[(&str, &str)]) -> RequestBuilder {
        self.request(Method::GET, path, query)
    }

    fn request(&self, method: Method, path: &str, query: &[(&str, &str)]) -> RequestBuilder {
        let mut url = self.base.join(path).expect("static path");
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        self.http.request(method, url)
    }

    async fn send(&self, req: RequestBuilder) -> Result<Response, DdgError> {
        let res = req.send().await?;
        match res.status() {
            s if s.is_success() => Ok(res),
            s => Err(DdgError::Status(s)),
        }
    }
}

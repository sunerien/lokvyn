use super::{fetch_models, get_json, parse_running_models, request_bytes, valid_model_name};
use reqwest::Method;
use serde_json::json;
use std::time::Duration;

pub(super) static MUTATION_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const TIMEOUT: Duration = Duration::from_secs(5);

fn model_key(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let local = lower.strip_prefix("registry.ollama.ai/").unwrap_or(&lower);
    let local = local.strip_prefix("library/").unwrap_or(local);
    if local
        .rsplit('/')
        .next()
        .is_some_and(|part| part.contains(':'))
    {
        local.to_string()
    } else {
        format!("{local}:latest")
    }
}

// Only allow local destinations in [namespace/]model:tag form.
fn valid_destination(name: &str) -> bool {
    let Some((path, tag)) = name.split_once(':') else {
        return false;
    };
    let valid = |part: &str| {
        part.len() <= 128
            && part
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    name.len() <= 255 && path.split('/').count() <= 2 && path.split('/').all(valid) && valid(tag)
}

async fn ensure_idle(base: &str, source: &str) -> Result<(), &'static str> {
    let data = get_json(&format!("{base}/api/ps"), TIMEOUT, 1024 * 1024).await?;
    if parse_running_models(&data)?
        .iter()
        .any(|m| model_key(&m.name) == model_key(source))
    {
        return Err("running");
    }
    Ok(())
}

async fn manage(
    base: &str,
    action: &str,
    source: &str,
    expected: &str,
    destination: Option<&str>,
) -> Result<(), &'static str> {
    match (action, destination) {
        ("delete", None) => {}
        ("rename" | "duplicate", Some(name)) if valid_destination(name) => {}
        _ => return Err("invalid"),
    }
    if !valid_model_name(source) || source.split('/').any(|s| matches!(s, "" | "." | "..")) {
        return Err("invalid");
    }
    let tags = format!("{base}/api/tags");
    let models = fetch_models(&tags, TIMEOUT).await?;
    let matches = |model: &super::OllamaModel| model.digest.as_deref() == Some(expected);
    let source_matches =
        |items: &[super::OllamaModel]| items.iter().any(|m| m.name == source && matches(m));
    let target_matches = |items: &[super::OllamaModel], key: &str| {
        items
            .iter()
            .any(|m| model_key(&m.name) == key && matches(m))
    };
    if !source_matches(&models) {
        return Err("changed");
    }
    if let Some(target) = destination {
        let key = model_key(target);
        if models.iter().any(|m| model_key(&m.name) == key) {
            return Err("exists");
        }
        if action == "rename" {
            ensure_idle(base, source).await?;
        }
        request_bytes(
            &format!("{base}/api/copy"),
            Method::POST,
            Some(json!({"source":source,"destination":target})),
            TIMEOUT,
            65536,
        )
        .await
        .map_err(|_| "unverified")?;
        // Never remove the source based on a successful HTTP status alone.
        let after = fetch_models(&tags, TIMEOUT)
            .await
            .map_err(|_| "unverified")?;
        if !target_matches(&after, &key) || !source_matches(&after) {
            return Err("unverified");
        }
        if action == "duplicate" {
            return Ok(());
        }
    }
    ensure_idle(base, source)
        .await
        .map_err(|e| if destination.is_some() { "partial" } else { e })?;
    // The local service can also be changed by another client while checking runtime status.
    let current = fetch_models(&tags, TIMEOUT)
        .await
        .map_err(|_| "unverified")?;
    if !source_matches(&current)
        || destination.is_some_and(|target| !target_matches(&current, &model_key(target)))
    {
        return Err("unverified");
    }
    // A timeout can occur after the server has already performed the deletion.
    let _response = request_bytes(
        &format!("{base}/api/delete"),
        Method::DELETE,
        Some(json!({"model":source})),
        TIMEOUT,
        65536,
    )
    .await;
    let after = fetch_models(&tags, TIMEOUT)
        .await
        .map_err(|_| "unverified")?;
    if destination.is_some_and(|target| !target_matches(&after, &model_key(target))) {
        return Err("unverified");
    }
    if after
        .iter()
        .any(|m| model_key(&m.name) == model_key(source))
    {
        return Err(if destination.is_some() {
            "partial"
        } else {
            "unverified"
        });
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn ollama_manage_model(
    action: String,
    model_name: String,
    expected_digest: String,
    destination: Option<String>,
) -> Result<(), String> {
    let _activity = super::service::activity()?;
    let _mutation = MUTATION_LOCK.try_lock().map_err(|_| "busy")?;
    let _pull = super::OLLAMA_PULL_LOCK.try_lock().map_err(|_| "busy")?;
    manage(
        "http://127.0.0.1:11434",
        &action,
        &model_name,
        &expected_digest,
        destination.as_deref(),
    )
    .await
    .map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const ID: &str = "abababababababababababababababababababababababababababababababab";
    fn inventory(names: &[&str]) -> Value {
        json!({"models": names.iter().map(|name| json!({"name":name,"digest":ID})).collect::<Vec<_>>()})
    }

    fn run(
        action: &str,
        target: Option<&str>,
        requests: Vec<(&'static str, Value, Value)>,
    ) -> Result<(), &'static str> {
        crate::tests::with_ollama(requests, |base| {
            tauri::async_runtime::block_on(manage(base, action, "alpha:latest", ID, target))
        })
    }

    fn tags(names: &[&str]) -> (&'static str, Value, Value) {
        ("GET /api/tags", Value::Null, inventory(names))
    }
    fn idle() -> (&'static str, Value, Value) {
        ("GET /api/ps", Value::Null, inventory(&[]))
    }
    fn copy() -> (&'static str, Value, Value) {
        (
            "POST /api/copy",
            json!({"source":"alpha:latest","destination":"beta:8b"}),
            json!({"status":"success"}),
        )
    }
    fn delete() -> (&'static str, Value, Value) {
        (
            "DELETE /api/delete",
            json!({"model":"alpha:latest"}),
            Value::Null,
        )
    }

    #[test]
    fn verifies_the_copy_before_removing_the_old_tag() {
        let original = || tags(&["alpha:latest"]);
        let both = || tags(&["alpha:latest", "beta:8b"]);
        assert_eq!(
            run(
                "duplicate",
                Some("beta:8b"),
                vec![original(), copy(), both()]
            ),
            Ok(())
        );
        assert_eq!(
            run(
                "rename",
                Some("beta:8b"),
                vec![
                    original(),
                    idle(),
                    copy(),
                    both(),
                    idle(),
                    both(),
                    delete(),
                    tags(&["beta:8b"])
                ]
            ),
            Ok(())
        );
        assert_eq!(
            run(
                "delete",
                None,
                vec![original(), idle(), original(), delete(), tags(&[])]
            ),
            Ok(())
        );
        assert_eq!(
            run(
                "rename",
                Some("beta:8b"),
                vec![
                    original(),
                    idle(),
                    copy(),
                    both(),
                    idle(),
                    both(),
                    delete(),
                    both()
                ]
            ),
            Err("partial")
        );
    }

    #[test]
    fn checks_both_digests_again_immediately_before_delete() {
        let mut changed = inventory(&["alpha:latest", "beta:8b"]);
        changed["models"][1]["digest"] = json!("c".repeat(64));
        assert_eq!(
            run(
                "rename",
                Some("beta:8b"),
                vec![
                    tags(&["alpha:latest"]),
                    idle(),
                    copy(),
                    tags(&["alpha:latest", "beta:8b"]),
                    idle(),
                    ("GET /api/tags", Value::Null, changed)
                ]
            ),
            Err("unverified")
        );
    }

    #[test]
    fn refuses_stale_sources_collisions_and_loaded_models() {
        assert_eq!(
            run(
                "rename",
                Some("beta:8b"),
                vec![tags(&["alpha:latest", "Beta:8b"])]
            ),
            Err("exists")
        );
        assert_eq!(
            run(
                "duplicate",
                Some("library/alpha:latest"),
                vec![tags(&["alpha:latest"])]
            ),
            Err("exists")
        );
        assert_eq!(
            run(
                "delete",
                None,
                vec![(
                    "GET /api/tags",
                    Value::Null,
                    json!({"models":[{"name":"alpha:latest","digest":"c".repeat(64)}]})
                )]
            ),
            Err("changed")
        );
        assert_eq!(
            run(
                "delete",
                None,
                vec![
                    tags(&["alpha:latest"]),
                    ("GET /api/ps", Value::Null, inventory(&["alpha:latest"]))
                ]
            ),
            Err("running")
        );
        assert_eq!(
            run(
                "rename",
                Some("beta:8b"),
                vec![
                    tags(&["alpha:latest"]),
                    idle(),
                    copy(),
                    tags(&["alpha:latest"])
                ]
            ),
            Err("unverified")
        );
        for name in [
            "../test:1",
            "/tag",
            "a:../tag",
            "foo:bar:baz",
            "",
            "bad name",
        ] {
            assert!(run("duplicate", Some(name), vec![]).is_err());
        }
    }
}

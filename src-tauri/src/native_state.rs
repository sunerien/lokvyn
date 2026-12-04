use std::collections::{HashMap, HashSet};

use crate::native_ollama::{LocalModel, ModelSnapshot};

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum ModelView {
    #[default]
    Installed,
    Running,
}

pub struct PendingAction {
    request_id: u64,
    pub loaded: bool,
    pub result: Option<Result<(), String>>,
}

#[derive(Default)]
pub struct ModelState {
    pub models: Vec<LocalModel>,
    pub running: HashSet<String>,
    pub pending: HashMap<String, PendingAction>,
    pub errors: HashMap<String, String>,
    pub refresh_id: Option<u64>,
    pub refresh_needed: bool,
    pub connected: bool,
    pub version: Option<String>,
    pub message: String,
    next_request_id: u64,
}

impl ModelState {
    fn next_id(&mut self) -> u64 {
        self.next_request_id += 1;
        self.next_request_id
    }

    pub fn can_refresh(&self) -> bool {
        self.refresh_id.is_none() && self.pending.values().all(|action| action.result.is_some())
    }

    pub fn begin_refresh(&mut self) -> Option<u64> {
        if !self.can_refresh() {
            return None;
        }
        let id = self.next_id();
        self.refresh_id = Some(id);
        self.refresh_needed = false;
        self.message = "正在读取 Ollama 模型状态…".to_owned();
        Some(id)
    }

    pub fn finish_refresh(&mut self, id: u64, result: Result<ModelSnapshot, String>) {
        if self.refresh_id != Some(id) {
            return;
        }
        self.refresh_id = None;
        match result {
            Ok(snapshot) => {
                self.models = snapshot.models;
                self.running = snapshot.running;
                self.version = Some(snapshot.version);
                self.connected = true;
                for (name, action) in self.pending.drain() {
                    let error = match action.result {
                        Some(Err(error)) => Some(error),
                        _ if self.running.contains(&name) != action.loaded => {
                            Some("Ollama 当前状态与操作预期不一致，请重试".to_owned())
                        }
                        _ => None,
                    };
                    if let Some(error) = error {
                        self.errors.insert(name, error);
                    }
                }
                self.message = format!(
                    "已连接 · {} 个已安装模型 · {} 个运行中",
                    self.models.len(),
                    self.running.len()
                );
            }
            Err(error) => {
                // Keep the last complete snapshot and pending outcomes for explicit retry.
                self.connected = false;
                self.message = error;
            }
        }
    }

    pub fn can_change(&self, name: &str) -> bool {
        self.connected && self.refresh_id.is_none() && !self.pending.contains_key(name)
    }

    pub fn begin_change(&mut self, name: &str, loaded: bool) -> Option<u64> {
        if !self.can_change(name)
            || self.running.contains(name) == loaded
            || !self.models.iter().any(|model| model.name == name)
        {
            return None;
        }
        let id = self.next_id();
        self.pending.insert(
            name.to_owned(),
            PendingAction {
                request_id: id,
                loaded,
                result: None,
            },
        );
        self.errors.remove(name);
        self.refresh_needed = false;
        Some(id)
    }

    pub fn finish_change(&mut self, name: &str, id: u64, result: Result<(), String>) {
        let Some(action) = self.pending.get_mut(name) else {
            return;
        };
        if action.request_id != id || action.result.is_some() {
            return;
        }
        action.result = Some(result);
        self.refresh_needed = self.pending.values().all(|action| action.result.is_some());
    }

    pub fn visible_models(&self, view: ModelView, query: &str) -> Vec<usize> {
        let query = query.trim().to_lowercase();
        self.models
            .iter()
            .enumerate()
            .filter(|(_, model)| {
                model.name.to_lowercase().contains(&query)
                    && (view == ModelView::Installed || self.running.contains(&model.name))
            })
            .map(|(index, _)| index)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_ollama::LocalModel;

    fn snapshot(running: &[&str]) -> ModelSnapshot {
        ModelSnapshot {
            models: ["alpha", "beta"]
                .into_iter()
                .map(|name| LocalModel {
                    name: name.to_owned(),
                    size: Some(1024),
                    modified_at: None,
                })
                .collect(),
            running: running.iter().map(|name| (*name).to_owned()).collect(),
            version: "test-version".to_owned(),
        }
    }

    fn connected() -> ModelState {
        let mut state = ModelState::default();
        let id = state.begin_refresh().unwrap();
        state.finish_refresh(id, Ok(snapshot(&[])));
        state
    }

    #[test]
    fn successful_operation_waits_for_authoritative_snapshot() {
        let mut state = connected();
        let id = state.begin_change("alpha", true).unwrap();
        state.finish_change("alpha", id, Ok(()));
        assert!(!state.running.contains("alpha"));
        assert!(state.pending.contains_key("alpha"));
        assert!(state.refresh_needed);
        let refresh = state.begin_refresh().unwrap();
        state.finish_refresh(refresh, Ok(snapshot(&["alpha"])));
        assert!(state.running.contains("alpha"));
        assert!(state.pending.is_empty());
    }

    #[test]
    fn concurrent_models_are_allowed_but_duplicates_and_refresh_are_gated() {
        let mut state = connected();
        let alpha = state.begin_change("alpha", true).unwrap();
        assert!(state.begin_change("alpha", true).is_none());
        let beta = state.begin_change("beta", true).unwrap();
        assert!(state.begin_refresh().is_none());
        state.finish_change("alpha", alpha, Ok(()));
        assert!(!state.refresh_needed);
        assert!(state.begin_refresh().is_none());
        state.finish_change("beta", beta, Ok(()));
        assert!(state.refresh_needed);
        let refresh = state.begin_refresh().unwrap();
        assert!(state.begin_refresh().is_none());
        assert!(state.begin_change("beta", false).is_none());
        state.finish_refresh(refresh, Ok(snapshot(&["alpha", "beta"])));
        assert!(state.pending.is_empty());
        assert_eq!(state.running.len(), 2);
    }

    #[test]
    fn stale_worker_results_cannot_replace_current_state() {
        let mut state = connected();
        let id = state.begin_change("alpha", true).unwrap();
        state.finish_change("alpha", id + 1, Ok(()));
        assert!(!state.refresh_needed);
        state.finish_change("alpha", id, Ok(()));
        let refresh = state.begin_refresh().unwrap();
        state.finish_refresh(refresh + 1, Ok(snapshot(&["beta"])));
        assert_eq!(state.refresh_id, Some(refresh));
        assert!(state.running.is_empty());
        state.finish_refresh(refresh, Ok(snapshot(&["alpha"])));
        state.finish_refresh(refresh, Ok(snapshot(&[])));
        assert!(state.running.contains("alpha"));
    }

    #[test]
    fn failed_reconciliation_preserves_lists_and_pending_until_explicit_retry() {
        let mut state = connected();
        let id = state.begin_change("alpha", true).unwrap();
        state.finish_change("alpha", id, Ok(()));
        let refresh = state.begin_refresh().unwrap();
        state.finish_refresh(refresh, Err("offline".to_owned()));
        assert_eq!(state.models.len(), 2);
        assert_eq!(state.version.as_deref(), Some("test-version"));
        assert!(state.pending.contains_key("alpha"));
        assert!(!state.connected);
        assert!(!state.refresh_needed);
        assert!(state.begin_change("beta", true).is_none());
        let retry = state.begin_refresh().unwrap();
        state.finish_refresh(retry, Ok(snapshot(&["alpha"])));
        assert!(state.connected);
        assert!(state.pending.is_empty());
    }

    #[test]
    fn failed_operation_reconciles_and_allows_retry() {
        let mut state = connected();
        let id = state.begin_change("alpha", true).unwrap();
        state.finish_change("alpha", id, Err("operation failed".to_owned()));
        assert!(state.pending.contains_key("alpha"));
        let refresh = state.begin_refresh().unwrap();
        state.finish_refresh(refresh, Ok(snapshot(&[])));
        assert_eq!(state.errors.get("alpha").unwrap(), "operation failed");
        assert!(state.begin_change("alpha", true).is_some());
        assert!(!state.errors.contains_key("alpha"));
    }

    #[test]
    fn mismatched_success_has_per_model_feedback() {
        let mut state = connected();
        let id = state.begin_change("alpha", true).unwrap();
        state.finish_change("alpha", id, Ok(()));
        let refresh = state.begin_refresh().unwrap();
        state.finish_refresh(refresh, Ok(snapshot(&[])));
        assert!(state.errors.contains_key("alpha"));
        assert!(!state.running.contains("alpha"));
    }

    #[test]
    fn unload_uses_authoritative_state_and_filters_by_view_and_name() {
        let mut state = connected();
        let refresh = state.begin_refresh().unwrap();
        state.finish_refresh(refresh, Ok(snapshot(&["alpha"])));
        assert_eq!(
            state.visible_models(ModelView::Installed, "  ALP  "),
            vec![0]
        );
        assert_eq!(state.visible_models(ModelView::Running, ""), vec![0]);
        assert!(state.visible_models(ModelView::Running, "beta").is_empty());
        let id = state.begin_change("alpha", false).unwrap();
        state.finish_change("alpha", id, Ok(()));
        assert!(state.running.contains("alpha"));
        let refresh = state.begin_refresh().unwrap();
        state.finish_refresh(refresh, Ok(snapshot(&[])));
        assert!(state.visible_models(ModelView::Running, "").is_empty());
    }

    #[test]
    fn changes_require_a_known_model_and_confirmed_connection() {
        let mut state = ModelState::default();
        assert!(state.begin_change("alpha", true).is_none());
        let mut state = connected();
        assert!(state.begin_change("missing", true).is_none());
        assert!(state.begin_change("alpha", false).is_none());
    }
}

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    sync::mpsc::{self, Receiver, Sender},
    thread,
};

use cpui::{App, Color, Locale, Options, TableColumn, Theme, Ui, Waker};
use lokvyn::{
    native_ollama::{fetch_snapshot, set_model_loaded, ModelSnapshot},
    native_state::{ModelState, ModelView},
};

enum WorkerResult {
    Refreshed {
        id: u64,
        result: Result<ModelSnapshot, String>,
    },
    ModelChanged {
        id: u64,
        name: String,
        result: Result<(), String>,
    },
}

struct LokvynNativeApp {
    state: ModelState,
    query: String,
    view: ModelView,
    started: bool,
    sender: Sender<WorkerResult>,
    receiver: Receiver<WorkerResult>,
}

impl LokvynNativeApp {
    fn new() -> Self {
        let (sender, receiver) = mpsc::channel();
        Self {
            state: ModelState::default(),
            query: String::new(),
            view: ModelView::Installed,
            started: false,
            sender,
            receiver,
        }
    }

    fn refresh(&mut self, waker: Waker) {
        let Some(id) = self.state.begin_refresh() else {
            return;
        };
        let sender = self.sender.clone();
        thread::spawn(move || {
            let result = runtime().and_then(|runtime| runtime.block_on(fetch_snapshot()));
            let _ = sender.send(WorkerResult::Refreshed { id, result });
            waker.wake();
        });
    }

    fn change_model(&mut self, name: String, loaded: bool, waker: Waker) {
        let Some(id) = self.state.begin_change(&name, loaded) else {
            return;
        };
        let sender = self.sender.clone();
        thread::spawn(move || {
            let result =
                runtime().and_then(|runtime| runtime.block_on(set_model_loaded(&name, loaded)));
            let _ = sender.send(WorkerResult::ModelChanged { id, name, result });
            waker.wake();
        });
    }

    fn receive_worker_results(&mut self) {
        while let Ok(result) = self.receiver.try_recv() {
            match result {
                WorkerResult::Refreshed { id, result } => self.state.finish_refresh(id, result),
                WorkerResult::ModelChanged { id, name, result } => {
                    self.state.finish_change(&name, id, result);
                }
            }
        }
    }
}

impl App for LokvynNativeApp {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        self.receive_worker_results();
        if !self.started || self.state.refresh_needed {
            self.started = true;
            self.refresh(ui.waker());
        }

        let waker = ui.waker();
        ui.column().p(16).gap(10).children(|ui| {
            ui.row().items_center().justify_between().children(|ui| {
                ui.heading("Lokvyn");
                if ui
                    .button(if self.state.connected {
                        "刷新"
                    } else {
                        "重新连接"
                    })
                    .small()
                    .disabled(!self.state.can_refresh())
                    .clicked()
                {
                    self.refresh(waker.clone());
                }
            });
            ui.separator();
            ui.row().gap(16).h_fill().children(|ui| {
                ui.column()
                    .w(180)
                    .h_fill()
                    .p(8)
                    .gap(6)
                    .bg_muted()
                    .rounded_lg()
                    .children(|ui| {
                        ui.sidebar_label("模型");
                        ui.sidebar_item(&mut self.view, ModelView::Installed, "已安装模型")
                            .badge(self.state.models.len());
                        ui.sidebar_item(&mut self.view, ModelView::Running, "运行中的模型")
                            .badge(self.state.running.len());
                        ui.separator();
                        ui.text("本地 Ollama").text_sm();
                        ui.text("127.0.0.1:11434").text_sm().muted();
                    });

                ui.column().w_fill().h_fill().gap(12).children(|ui| {
                    ui.heading(match self.view {
                        ModelView::Installed => "已安装模型",
                        ModelView::Running => "运行中的模型",
                    });
                    ui.text_input(&mut self.query)
                        .placeholder("搜索本地模型…")
                        .clearable()
                        .w_fill();
                    let visible = self.state.visible_models(self.view, &self.query);
                    if visible.is_empty() {
                        let text =
                            if self.state.refresh_id.is_some() && self.state.models.is_empty() {
                                "正在读取本机 Ollama 模型…"
                            } else if !self.state.connected && self.state.models.is_empty() {
                                "无法读取模型，请点击重新连接重试"
                            } else if self.state.models.is_empty() {
                                "没有已安装模型，请先下载模型后刷新"
                            } else if !self.query.trim().is_empty() {
                                "没有匹配的模型，请调整搜索条件"
                            } else {
                                "当前没有运行中的模型"
                            };
                        ui.text(text).muted();
                    }
                    let columns = [
                        TableColumn::new("模型名称").w_fill(),
                        TableColumn::new("大小").w(90),
                        TableColumn::new("修改时间").w(180),
                        TableColumn::new("状态").w(110),
                        TableColumn::new("操作").w(90),
                    ];
                    let state = &self.state;
                    let mut pending_action = None;
                    ui.table(&columns, visible.len())
                        .row_height(64)
                        .h_fill()
                        .show(|row, index| {
                            let model = &state.models[visible[index]];
                            let running = state.running.contains(&model.name);
                            let pending = state.pending.get(&model.name);
                            row.cell(|ui| {
                                ui.column().gap(2).children(|ui| {
                                    ui.text(&model.name)
                                        .text_sm()
                                        .truncate()
                                        .tooltip(&model.name);
                                    if let Some(error) = state.errors.get(&model.name) {
                                        let danger = ui.theme().danger;
                                        ui.text(error)
                                            .text_sm()
                                            .text_color(danger)
                                            .truncate()
                                            .tooltip(error);
                                    }
                                });
                            });
                            row.text(format_size(model.size));
                            row.text(model.modified_at.as_deref().unwrap_or("—"))
                                .truncate();
                            row.tooltip(model.modified_at.as_deref().unwrap_or("—"));
                            let status = match pending {
                                Some(action) if action.result.is_some() => "等待确认",
                                Some(action) if action.loaded => "加载中…",
                                Some(_) => "卸载中…",
                                None if !state.connected => "待刷新",
                                None if running => "运行中",
                                None => "已安装",
                            };
                            row.text(status);
                            row.cell(|ui| {
                                if ui
                                    .button(if running { "卸载" } else { "加载" })
                                    .small()
                                    .disabled(!state.can_change(&model.name))
                                    .clicked()
                                {
                                    pending_action = Some((model.name.clone(), !running));
                                }
                            });
                        });
                    if let Some((name, loaded)) = pending_action {
                        self.change_model(name, loaded, waker.clone());
                    }
                });
            });
            ui.separator();
            let color = if self.state.connected {
                ui.theme().success
            } else {
                ui.theme().warning
            };
            ui.row().items_center().gap(8).children(|ui| {
                ui.text(if self.state.connected {
                    "已连接"
                } else {
                    "连接待确认"
                })
                .text_sm()
                .text_color(color);
                ui.text(&self.state.message).text_sm().muted().truncate();
                if let Some(version) = &self.state.version {
                    ui.text(format!("Ollama {version}")).text_sm().muted();
                }
            });
        });
    }
}

fn runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "无法启动本地请求任务".to_owned())
}

fn format_size(bytes: Option<u64>) -> String {
    let Some(bytes) = bytes else {
        return "—".to_owned();
    };
    const GIB: u64 = 1024 * 1024 * 1024;
    const MIB: u64 = 1024 * 1024;
    if bytes >= GIB {
        format!("{:.1} GiB", bytes as f64 / GIB as f64)
    } else {
        format!("{:.0} MiB", bytes as f64 / MIB as f64)
    }
}

fn main() -> Result<(), cpui::Error> {
    let accent = Color::hex(0x1677ff);
    let options = Options::new("Lokvyn")
        .size(1320, 820)
        .min_size(1000, 600)
        .locale(Locale::zh_cn())
        .themes(
            Theme::light().with_accent(accent),
            Theme::dark().with_accent(accent),
        );
    cpui::run(options, LokvynNativeApp::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_results_preserve_pending_until_snapshot_arrives() {
        let mut app = LokvynNativeApp::new();
        let id = app.state.begin_refresh().unwrap();
        app.sender
            .send(WorkerResult::Refreshed {
                id,
                result: Ok(ModelSnapshot {
                    models: vec![lokvyn::native_ollama::LocalModel {
                        name: "alpha".to_owned(),
                        size: Some(1024),
                        modified_at: None,
                    }],
                    running: Default::default(),
                    version: "test".to_owned(),
                }),
            })
            .unwrap();
        app.receive_worker_results();
        let id = app.state.begin_change("alpha", true).unwrap();
        app.sender
            .send(WorkerResult::ModelChanged {
                id,
                name: "alpha".to_owned(),
                result: Ok(()),
            })
            .unwrap();
        app.receive_worker_results();
        assert!(!app.state.running.contains("alpha"));
        assert!(app.state.pending.contains_key("alpha"));
        assert!(app.state.refresh_needed);
    }

    #[test]
    fn sizes_handle_missing_and_binary_units() {
        assert_eq!(format_size(None), "—");
        assert_eq!(format_size(Some(1024 * 1024)), "1 MiB");
        assert_eq!(format_size(Some(1024 * 1024 * 1024)), "1.0 GiB");
    }
}

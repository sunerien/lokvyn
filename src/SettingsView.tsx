import { useState } from "react";
import {
  Box,
  RefreshCw,
  RotateCcw,
  Rows2,
  Rows3,
  Server,
  SlidersHorizontal,
} from "lucide-react";
import type { Connection } from "./App";
import { origin } from "./apiExample";
import EngineUpdates from "./EngineUpdates";
import CopyButton from "./CopyButton";
import { Select } from "./FormControls";
import { translate, type Locale } from "./i18n";
import {
  defaults,
  intervals,
  startupPages,
  type Preferences,
} from "./preferences";

const densities = [
  { value: "standard", label: "Standard", icon: Rows2 },
  { value: "compact", label: "Compact", icon: Rows3 },
] as const;

type Props = {
  preferences: Preferences;
  update: (changes: Partial<Preferences>) => void;
  unsaved: boolean;
  connection: Connection;
  control: (restart: boolean) => void;
  controlling: boolean;
  upgrade: (version: string) => Promise<void>;
  updated: boolean;
  serviceError?: string;
  connect: (allowStart: boolean) => void;
  appVersion: string;
};

export default function SettingsView({
  preferences,
  update,
  unsaved,
  connection,
  connect,
  control,
  controlling,
  upgrade,
  updated,
  serviceError,
  appVersion,
}: Props) {
  const { locale, density, autoStart, runtimeRefresh, startPage } = preferences;
  const t = (key: string) => translate(locale, key);
  const [confirming, setConfirming] = useState(false);
  const checking = connection.state === "connecting";
  const available = connection.state === "connected";
  const owned = !checking && !!connection.owner;
  return (
    <section className="settings-view">
      <div className="settings-section">
        <div className="settings-heading">
          <h2>
            <SlidersHorizontal size={16} />
            {t("Workspace")}
          </h2>
          {!confirming && (
            <button className="text-button" onClick={() => setConfirming(true)}>
              <RotateCcw size={14} />
              {t("Restore defaults")}
            </button>
          )}
        </div>
        {confirming && (
          <div
            className="settings-reset"
            role="group"
            aria-label={t("Restore defaults")}
            onKeyDown={(event) => {
              if (event.key === "Escape") setConfirming(false);
            }}
          >
            <span>
              {t(
                "Reset preferences to their defaults? Models and chats will be kept.",
              )}
            </span>
            <div>
              <button
                className="text-button"
                autoFocus
                onClick={() => setConfirming(false)}
              >
                {t("Cancel")}
              </button>
              <button
                onClick={() => {
                  update(defaults);
                  setConfirming(false);
                }}
              >
                {t("Confirm reset")}
              </button>
            </div>
          </div>
        )}
        {unsaved && (
          <p className="settings-warning" role="alert">
            {t(
              "Could not save preferences. Changes apply only to this session.",
            )}
          </p>
        )}
        <div className="preference-row">
          <span>{t("Language")}</span>
          <Select
            label={t("Language")}
            value={locale}
            onChange={(value) => update({ locale: value as Locale })}
            options={[
              { value: "en", label: "English" },
              { value: "zh-CN", label: "简体中文" },
            ]}
          />
        </div>
        <div className="preference-row">
          <span id="page-style-label">{t("Page style")}</span>
          <div
            className="density-switch"
            role="radiogroup"
            aria-labelledby="page-style-label"
          >
            {densities.map(({ value, label, icon: Icon }) => (
              <label key={value}>
                <input
                  type="radio"
                  name="density"
                  value={value}
                  checked={density === value}
                  onChange={() => update({ density: value })}
                />
                <Icon size={16} aria-hidden="true" />
                {t(label)}
              </label>
            ))}
          </div>
        </div>
        <div className="preference-row">
          <span>{t("Startup page")}</span>
          <Select
            label={t("Startup page")}
            value={startPage}
            options={startupPages.map((value) => ({ value, label: t(value) }))}
            onChange={(value) =>
              update({ startPage: value as Preferences["startPage"] })
            }
          />
        </div>
        <div className="preference-row">
          <span>{t("Running models refresh")}</span>
          <Select
            label={t("Running models refresh")}
            value={runtimeRefresh}
            options={intervals.map((value) => ({
              value,
              label:
                value === "0"
                  ? t("Manual")
                  : t("{seconds} seconds").replace("{seconds}", value),
            }))}
            onChange={(value) =>
              update({ runtimeRefresh: value as Preferences["runtimeRefresh"] })
            }
          />
        </div>
      </div>
      <div className="settings-section">
        <div className="settings-heading">
          <h2>
            <Server size={16} />
            {t("Local Ollama")}
          </h2>
          <div className="settings-actions">
            {available && connection.probeMs !== undefined && (
              <span className="settings-version" role="status">
                {t("Last check")} · {connection.probeMs} ms
              </span>
            )}
            {connection.state === "unavailable" && !owned && (
              <button className="text-button" onClick={() => connect(true)}>
                {t("Start Ollama")}
              </button>
            )}
            <button
              className="text-button"
              disabled={checking || controlling}
              onClick={() => connect(false)}
            >
              <RefreshCw size={14} />
              {t("Test connection")}
            </button>
          </div>
        </div>
        <div className="preference-row">
          <span>{t("Service status")}</span>
          <div className="setting-value" role="status">
            <i className={available ? "status-dot online" : "status-dot"} />
            {available
              ? t("Available")
              : checking
                ? t("Connecting")
                : t("Unavailable")}
            {available && (
              <span className="settings-version">
                Ollama {connection.version}
              </span>
            )}
          </div>
        </div>
        {(available || owned) && (
          <div className="preference-row">
            <span>{t("Runtime source")}</span>
            <div className="setting-value">
              {t(
                connection.source === "external"
                  ? "External service"
                  : connection.source === "managed"
                    ? "Managed by Lokvyn"
                    : "System installation started by Lokvyn",
              )}
            </div>
          </div>
        )}
        {available && connection.source === "managed" && connection.owner && (
          <EngineUpdates
            key={connection.owner}
            owner={connection.owner}
            locale={locale}
            busy={controlling}
            automatic={preferences.engineChecks}
            setAutomatic={(engineChecks) => update({ engineChecks })}
            upgrade={upgrade}
          />
        )}
        {available && updated && connection.source === "managed" && (
          <p role="status">{t("Engine updated successfully.")}</p>
        )}
        {owned && (
          <div className="settings-actions">
            <button
              className="text-button"
              disabled={controlling}
              onClick={() => control(true)}
            >
              {t("Restart Ollama")}
            </button>
            <button
              className="text-button"
              disabled={controlling}
              onClick={() => control(false)}
            >
              {t("Stop Ollama")}
            </button>
            {controlling && <span role="status">{t("Updating service…")}</span>}
          </div>
        )}
        {(available || owned) && serviceError && (
          <p className="settings-warning" role="alert">
            {t(serviceError)}
          </p>
        )}
        {connection.state === "unavailable" && (
          <p className="settings-warning">
            {t(
              connection.reason ??
                "Check that Ollama is installed and running, then test again.",
            )}
          </p>
        )}
        <div className="preference-row">
          <span>{t("Local address")}</span>
          <div className="setting-value">
            <code>{origin}</code>
            <CopyButton label="Copy base URL" locale={locale} value={origin} />
          </div>
        </div>
        <div className="preference-row">
          <span>{t("Start Ollama automatically")}</span>
          <button
            type="button"
            role="switch"
            className="text-button settings-toggle"
            aria-label={t("Start Ollama automatically")}
            title={t(
              "Start the service if needed when opening Lokvyn. Turning this off leaves running services alone.",
            )}
            aria-checked={autoStart}
            onClick={() => update({ autoStart: !autoStart })}
          />
        </div>
      </div>
      <div className="settings-section">
        <div className="settings-heading">
          <h2>
            <Box size={16} />
            {t("Application")}
          </h2>
        </div>
        <div className="preference-row">
          <span>{t("Application version")}</span>
          <div>{appVersion || t("Version unavailable")}</div>
        </div>
        <div className="preference-row">
          <span>{t("Storage")}</span>
          <div>{t("Local chat history")}</div>
        </div>
      </div>
    </section>
  );
}

import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useId, useRef, useState } from "react";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import {
  useFullUrl,
  useRememberSites,
  useWebDestination,
} from "../../preferences/browserPreferences";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { parseExternalWebLink } from "@shared/computer/externalWebLink";
import { ExternalWebLinkDialog } from "@renderer/features/messages/components/ExternalWebLinkDialog";
import { ClearBrowserDialog } from "./ClearBrowserDialog";
import { ChromeTabSettings } from "./ChromeTabSettings";
import { ChromiumBridgeSettings } from "./ChromiumBridgeSettings";
import { DailyChromeProfileSettingsRow } from "./DailyChromeProfileSettingsRow";
import "./browser-settings.css";

function ComputerBrowserLogin() {
  const instructions = useId();
  const opening = useRef(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState("");
  async function open() {
    if (opening.current) return;
    opening.current = true;
    setLaunching(true);
    setError("");
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.openComputerBrowserProfile();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "请重试。");
    } finally {
      opening.current = false;
      setLaunching(false);
    }
  }
  return (
    <section className="settings-center-section browser-chrome-options">
      <h3>其他 Chrome 方式</h3>
      <div className="settings-center-form-row">
        <span>
          <strong>专用 Chrome</strong>
          <span id={instructions}>使用单独的 Chrome 登录状态。登录后关窗，@Computer 可沿用。</span>
        </span>
        <button
          type="button"
          className="settings-center-action browser-profile-launch"
          aria-describedby={instructions}
          disabled={launching}
          aria-busy={launching}
          onClick={() => void open()}
        >
          打开专用 Chrome
          {launching && <LoadingIndicator />}
        </button>
      </div>
      {error && (
        <Notification type="error" onClose={() => setError("")}>
          无法打开专用 Chrome。{error}
        </Notification>
      )}
      {isDesktop && <DailyChromeProfileSettingsRow />}
      <ChromeTabSettings />
    </section>
  );
}

export function BrowserSettings({ returnToComputer }: { returnToComputer?: () => void }) {
  const web = useWebDestination(),
    full = useFullUrl(),
    remember = useRememberSites();
  const [view, setView] = useState<"overview" | "history" | "returned">("overview");
  const history = view === "history";
  const [sites, setSites] = useState<string[]>();
  const [query, setQuery] = useState("");
  const [attempt, refresh] = useState(0);
  const [readError, setReadError] = useState(false);
  const [reading, setReading] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [removing, setRemoving] = useState(false);
  const removingRef = useRef(false);
  const [link, setLink] = useState<ReturnType<typeof parseExternalWebLink>>();
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState<{ text: string; type: "success" | "error" }>();

  const manage = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const readEpoch = useRef(0);
  useEffect(() => {
    if (view === "overview") return;
    const target = history ? search.current : manage.current;
    target?.focus({ preventScroll: true });
    if (history) target?.closest(".settings-center-detail")?.scrollTo(0, 0);
    else target?.scrollIntoView?.({ block: "nearest" });
  }, [history, view]);
  useEffect(() => {
    if (!history) return;
    const epoch = ++readEpoch.current;
    setReading(true);
    setReadError(false);
    void getDesktopRpc()
      .then((rpc) => rpc.request.listOpenedSites())
      .then(
        (result) => {
          if (epoch === readEpoch.current) setSites(result);
        },
        () => {
          if (epoch === readEpoch.current) setReadError(true);
        },
      )
      .finally(() => {
        if (epoch === readEpoch.current) setReading(false);
      });
    return () => {
      ++readEpoch.current;
    };
  }, [attempt, history]);
  function navigate(next: boolean) {
    setSelected([]);
    setNotice(undefined);
    setView(next ? "history" : "returned");
  }
  const matches = sites?.filter((site) => site.toLowerCase().includes(query.trim().toLowerCase()));
  const selectedSites = (matches ?? []).filter((site) => selected.includes(site));
  async function removeSelected() {
    if (!selectedSites.length || reading || readError || removingRef.current) return;
    removingRef.current = true;
    setRemoving(true);
    setNotice(undefined);
    try {
      const remaining = await (
        await getDesktopRpc()
      ).request.removeOpenedSites({ origins: selectedSites });
      setSites(remaining);
      setSelected([]);
      setNotice({ text: "已移除所选网站。", type: "success" });
      search.current?.focus();
    } catch {
      setNotice({ text: "无法移除所选网站，请重试。", type: "error" });
    } finally {
      removingRef.current = false;
      setRemoving(false);
    }
  }
  const openClear = () => {
    setNotice(undefined);
    setConfirm(true);
  };
  return (
    <>
      {history ? (
        <section
          className="settings-center-section browser-history"
          aria-label="浏览记录"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              if (query) setQuery("");
              else if (!removing) navigate(false);
            }
          }}
        >
          <div className="settings-heading-actions">
            <div className="browser-history-title">
              <SettingsIconButton
                icon="back"
                label="返回浏览器设置"
                disabled={removing}
                onClick={() => navigate(false)}
              />
              <h2>浏览记录</h2>
            </div>
            <div className="settings-organization-actions">
              {reading && sites && <LoadingIndicator label="正在刷新浏览记录" />}
              <SettingsIconButton
                label="刷新网站记录"
                icon="refresh"
                disabled={reading || removing}
                onClick={() => refresh((n) => n + 1)}
              />
              {selectedSites.length > 0 && (
                <button
                  type="button"
                  className="settings-center-action"
                  disabled={reading || readError || removing}
                  onClick={() => void removeSelected()}
                >
                  移除所选 ({selectedSites.length})
                </button>
              )}
            </div>
          </div>
          <input
            type="search"
            ref={search}
            aria-label="搜索浏览记录"
            placeholder="搜索浏览记录"
            value={query}
            onChange={(event) => {
              setSelected([]);
              setQuery(event.currentTarget.value);
            }}
          />
          {readError && (
            <>
              <Notification type="error">无法读取浏览记录。</Notification>
              <button
                className="settings-center-action"
                type="button"
                onClick={() => refresh((n) => n + 1)}
              >
                重试
              </button>
            </>
          )}
          {reading && !sites && (
            <div role="status" aria-label="正在读取浏览记录">
              <LoadingSkeleton scene="resource-list" label="正在读取浏览记录" />
            </div>
          )}
          {matches?.length ? (
            <ul>
              {matches.map((site) => (
                <li key={site}>
                  <input
                    type="checkbox"
                    aria-label={`选择 ${site}`}
                    checked={selected.includes(site)}
                    disabled={removing}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSelected((prior) =>
                        checked ? [...prior, site] : prior.filter((entry) => entry !== site),
                      );
                    }}
                  />
                  <button
                    className="browser-history-site"
                    type="button"
                    onClick={() => setLink(parseExternalWebLink(site))}
                  >
                    <bdi>{site}</bdi>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            !reading &&
            !readError && (
              <p className="browser-history-empty" role="status">
                {query.trim() && sites?.length ? "没有匹配的网站。" : "暂无浏览记录。"}
              </p>
            )
          )}
        </section>
      ) : (
        <>
          {isDesktop && <ChromiumBridgeSettings returnToComputer={returnToComputer} />}
          <section className="settings-center-section">
            <h3>常规</h3>
            <SettingsSelectRow
              title="网页链接"
              description="用于打开聊天中的 HTTPS 链接。"
              value={web.value}
              options={[
                { value: "system", label: "系统默认浏览器" },
                { value: "builtin", label: "内置浏览器" },
              ]}
              onChange={web.choose}
            />
            <SettingsSwitchRow
              title="显示完整网址"
              description="在链接确认框中显示路径、查询参数和片段。"
              checked={full.value === "on"}
              onChange={(v) => full.choose(v ? "on" : "off")}
            />
          </section>
          <section className="settings-center-section">
            <h3>隐私与安全</h3>
            <SettingsSwitchRow
              title="记住打开的网站"
              description="本次运行最多保留 50 个站点。"
              checked={remember.value === "on"}
              onChange={(next) => remember.choose(next ? "on" : "off")}
            />
            <div className="settings-center-form-row">
              <span>
                <strong>浏览记录</strong>
                <span>查看、搜索或移除站点。</span>
              </span>
              <button
                type="button"
                className="settings-center-action"
                aria-label="管理浏览记录"
                ref={manage}
                onClick={() => navigate(true)}
              >
                管理
              </button>
            </div>
            <div className="settings-center-form-row">
              <span>
                <strong>清除浏览数据</strong>
                <span>清除浏览记录或重置内置浏览器的网站数据。</span>
              </span>
              <button type="button" className="settings-center-action" onClick={openClear}>
                清除数据…
              </button>
            </div>
          </section>
          {[web, full, remember].some((pref) => pref.saveError) && (
            <Notification type="error">当前窗口已应用偏好，无法保存到此设备。</Notification>
          )}
          {isDesktop && <ComputerBrowserLogin />}
        </>
      )}
      {notice && (
        <Notification type={notice.type} onClose={() => setNotice(undefined)}>
          {notice.text}
        </Notification>
      )}
      {link && (
        <div
          onKeyDown={(event) => {
            if (event.key === "Escape") event.stopPropagation();
          }}
        >
          <ExternalWebLinkDialog target={link} onClose={() => setLink(undefined)} />
        </div>
      )}
      {confirm && (
        <ClearBrowserDialog
          onClose={() => setConfirm(false)}
          onHistoryCleared={() => {
            ++readEpoch.current;
            setReading(false);
            setReadError(false);
            setSites([]);
            setSelected([]);
          }}
          onComplete={(message) => {
            setConfirm(false);
            setNotice({ text: message, type: "success" });
          }}
        />
      )}
    </>
  );
}

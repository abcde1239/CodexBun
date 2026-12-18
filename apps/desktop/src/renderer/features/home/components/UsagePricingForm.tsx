import { useState, type FormEvent } from "react";
import { usageRateFields, type UsagePricing, type UsageRates } from "@shared/app/usageStats";

const labels = {
  input: "普通输入",
  cached: "缓存读取",
  cacheWrite: "缓存写入",
  output: "输出",
};

export function UsagePricingForm({
  pricing,
  loading,
  save,
}: {
  pricing: UsagePricing[];
  loading: boolean;
  save: (pricing: UsagePricing) => Promise<void>;
}) {
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const current = pricing.find(
    ({ provider, model }) => JSON.stringify([provider, model]) === selected,
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const providerField = form.get("provider");
    const modelField = form.get("model");
    const provider = typeof providerField === "string" ? providerField.trim() : "";
    const model = typeof modelField === "string" ? modelField.trim() : "";
    const remove = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "remove";
    const rates = remove
      ? null
      : (Object.fromEntries(
          usageRateFields.map((key) => [key, Number(form.get(key))]),
        ) as UsageRates);
    setNotice("");
    setSaving(true);
    try {
      await save({ provider, model, rates });
      setSelected(remove ? "" : JSON.stringify([provider, model]));
      setNotice(remove ? "已移除单价。" : "已保存单价。");
    } catch {
      setNotice("无法保存单价。请检查供应商、模型和价格后重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details>
      <summary>设置估算单价</summary>
      <p>
        按供应商和模型 ID 设置每百万 Token 的美元价格。填入 0
        表示该类免费。变更只适用于之后记录的样本。估算基于本机记录与手动单价，不代表账单。
      </p>
      <label className="usage-pricing-choice">
        供应商与模型
        <select
          value={current ? selected : ""}
          disabled={saving}
          onChange={(event) => {
            setSelected(event.target.value);
            setNotice("");
          }}
        >
          <option value="">手动输入 ID</option>
          {pricing.map(({ provider, model }) => {
            const key = JSON.stringify([provider, model]);
            return (
              <option key={key} value={key}>
                {provider} / {model}
              </option>
            );
          })}
        </select>
      </label>
      <form key={selected} className="usage-pricing-form" onSubmit={submit}>
        <label>
          供应商 ID
          <input
            name="provider"
            required
            maxLength={200}
            readOnly={!!current}
            defaultValue={current?.provider}
            spellCheck={false}
          />
        </label>
        <label>
          模型 ID
          <input
            name="model"
            required
            maxLength={200}
            readOnly={!!current}
            defaultValue={current?.model}
            spellCheck={false}
          />
        </label>
        {usageRateFields.map((key) => (
          <label key={key}>
            {labels[key]}
            <input
              name={key}
              type="number"
              inputMode="decimal"
              required
              min={0}
              max={1_000_000}
              step="any"
              defaultValue={current?.rates?.[key]}
            />
          </label>
        ))}
        <div className="usage-actions">
          <button type="submit" disabled={loading || saving}>
            保存单价
          </button>
          {current?.rates && (
            <button type="submit" value="remove" formNoValidate disabled={loading || saving}>
              移除单价
            </button>
          )}
        </div>
      </form>
      <p role="status">{notice}</p>
    </details>
  );
}

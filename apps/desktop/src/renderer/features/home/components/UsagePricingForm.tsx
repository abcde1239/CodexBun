import { useNotification } from "@renderer/features/app/components/Notification";
import { useState, type FormEvent } from "react";
import { usageRateFields, type UsagePricing, type UsageRates } from "@shared/app/usageStats";

import { usageMessages } from "../usage.messages";

const { pricing: text } = usageMessages;
const labels = {
  input: text.uncachedInput,
  cached: usageMessages.cacheRead,
  cacheWrite: usageMessages.cacheWrite,
  output: usageMessages.output,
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
  const [notice, notify] = useNotification();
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
    notify();
    setSaving(true);
    try {
      await save({ provider, model, rates });
      setSelected(remove ? "" : JSON.stringify([provider, model]));
      notify(remove ? text.removed : text.saved, "success");
    } catch {
      notify(text.saveFailed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <details>
      <summary>{text.summary}</summary>
      <p>{text.description}</p>
      <label className="usage-pricing-choice">
        {text.providerAndModel}
        <select
          value={current ? selected : ""}
          disabled={saving}
          onChange={(event) => {
            setSelected(event.target.value);
            notify();
          }}
        >
          <option value="">{text.enterIds}</option>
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
          {text.providerId}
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
          {text.modelId}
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
            {text.save}
          </button>
          {current?.rates && (
            <button type="submit" value="remove" formNoValidate disabled={loading || saving}>
              {text.remove}
            </button>
          )}
        </div>
      </form>
      {notice}
    </details>
  );
}

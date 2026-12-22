import { Notification } from "@renderer/features/app/components/Notification";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { petScales } from "@shared/app/pets.ts";
import type {
  DesktopPetSettings as PetSettings,
  PetScale,
  SetDesktopPetSettings,
} from "@shared/app/pets.ts";
import {
  getDesktopPetSettings,
  getDesktopPetPreview,
  importDesktopPet,
  setDesktopPetSettings,
} from "@renderer/services/platform/desktopPet";
import {
  subscribeDesktopPetChanged,
  type DesktopPetChanged,
} from "@renderer/services/platform/electrobun";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { appearanceMessages } from "./appearanceLocale";

export function DesktopPetSettings() {
  const group = useId();
  const [previewRevision, setPreviewRevision] = useState(0);
  const [settings, setSettings] = useState<PetSettings>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const inFlight = useRef<{ changed?: DesktopPetChanged } | undefined>(undefined);

  const update = useCallback(async (change?: SetDesktopPetSettings | "import" | "refresh") => {
    const flight: { changed?: DesktopPetChanged } = {};
    inFlight.current = flight;
    setBusy(true);
    setError("");
    try {
      const result = await (change === "import"
        ? importDesktopPet()
        : change && change !== "refresh"
          ? setDesktopPetSettings(change)
          : getDesktopPetSettings(change === "refresh"));
      // The reply supplies the catalog; a push during the request may carry newer settings.
      if (inFlight.current === flight) {
        setSettings({ ...result, ...flight.changed });
        if (change === "refresh") setPreviewRevision((revision) => revision + 1);
      }
    } catch {
      if (inFlight.current === flight) {
        setError(
          change === "import"
            ? appearanceMessages.pet.importError
            : change && change !== "refresh"
              ? appearanceMessages.pet.updateError
              : appearanceMessages.pet.readError,
        );
      }
    } finally {
      if (inFlight.current === flight) {
        inFlight.current = undefined;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeDesktopPetChanged((changed) => {
      if (inFlight.current) inFlight.current.changed = { ...inFlight.current.changed, ...changed };
      setSettings((current) => current && { ...current, ...changed });
    });
    void update();
    return () => {
      unsubscribe();
      inFlight.current = undefined;
    };
  }, [update]);

  const pets = settings?.pets ?? [];
  const selected = pets.find(({ key }) => key === settings?.selectedKey);
  const locked = busy || Boolean(error);
  return (
    <section className="settings-center-section">
      <h3>{appearanceMessages.pet.title}</h3>
      {settings && (
        <>
          {selected && (
            <PetPreview
              key={selected.key + ":" + previewRevision}
              petKey={selected.key}
              name={selected.name}
            />
          )}
          <PetScaleRow
            key={selected?.key}
            scale={settings.scale ?? 100}
            disabled={Boolean(error) || !selected}
            busy={busy}
            save={async (scale) => {
              if (!inFlight.current && selected)
                await update({ selectedKey: selected.key, enabled: settings.enabled, scale });
            }}
          />
          <SettingsSwitchRow
            title={appearanceMessages.pet.show}
            description={appearanceMessages.pet.showDescription}
            checked={Boolean(selected && settings.enabled)}
            disabled={locked || !selected}
            onChange={(enabled) => {
              if (!inFlight.current && selected)
                void update({ selectedKey: selected.key, enabled });
            }}
          />
        </>
      )}
      {!settings && busy && (
        <>
          <LoadingSkeleton scene="pet-preview" label={appearanceMessages.pet.loadingPetPreview} />
          <LoadingSkeleton scene="settings-pair" label={appearanceMessages.pet.loadingSettings} />
        </>
      )}
      {error && <Notification type="error">{error}</Notification>}
      <div className="settings-heading-actions">
        <h3 id={group}>{appearanceMessages.pet.installed}</h3>
        {settings && busy && (
          <LoadingSkeleton scene="control" label={appearanceMessages.pet.syncing} />
        )}
        <SettingsIconButton
          aria-disabled={busy}
          onClick={() => {
            if (!inFlight.current) void update("refresh");
          }}
          label={appearanceMessages.pet.refresh}
          icon="refresh"
        />
      </div>
      {!settings && busy && (
        <LoadingSkeleton scene="pet-library" label={appearanceMessages.pet.loadingPets} />
      )}
      {pets.length > 0 && settings && (
        <div className="settings-pet-library" role="radiogroup" aria-labelledby={group}>
          {pets.map((pet) => {
            const description =
              pet.key === "builtin:bun" ? appearanceMessages.pet.bunDescription : pet.description;
            return (
              <label key={pet.key}>
                <input
                  type="radio"
                  name={group}
                  value={pet.key}
                  checked={pet.key === selected?.key}
                  disabled={locked}
                  onChange={() => {
                    if (!inFlight.current)
                      void update({ selectedKey: pet.key, enabled: settings.enabled });
                  }}
                />
                <span>
                  <strong>{pet.name}</strong>
                  {description && <small>{description}</small>}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {settings && pets.length === 0 && <p role="status">{appearanceMessages.pet.empty}</p>}
      <div className="settings-center-form-row">
        <span>
          <strong>{appearanceMessages.pet.custom}</strong>
          <span id="pet-import-formats">{appearanceMessages.pet.importFormats}</span>
        </span>
        <button
          type="button"
          className="settings-center-action"
          aria-describedby="pet-import-formats"
          disabled={busy}
          onClick={() => {
            if (!inFlight.current) void update("import");
          }}
        >
          {appearanceMessages.pet.import}
        </button>
      </div>
    </section>
  );
}

function PetScaleRow({
  scale,
  disabled,
  busy,
  save,
}: {
  scale: PetScale;
  disabled: boolean;
  busy: boolean;
  save: (scale: PetScale) => Promise<void>;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<PetScale>();
  const value = draft ?? scale;
  // The native change event fires when a pointer drag commits or a keyboard step finishes.
  const commit = useEffectEvent(async (index: number) => {
    const next = petScales[index];
    if (disabled || busy || next === undefined || next === scale) {
      setDraft(undefined);
      return;
    }
    setDraft(next);
    await save(next);
    setDraft(undefined);
  });
  useEffect(() => {
    const range = input.current;
    if (!range) return;
    const change = () => void commit(range.valueAsNumber);
    range.addEventListener("change", change);
    return () => range.removeEventListener("change", change);
  }, []);
  return (
    <div className="settings-center-form-row">
      <label htmlFor={id} className="settings-pet-scale-label">
        <strong>{appearanceMessages.pet.scale}</strong>
        <span id={id + "-description"}>{appearanceMessages.pet.scaleDescription}</span>
      </label>
      <span className="settings-pet-scale">
        <input
          ref={input}
          id={id}
          type="range"
          min={0}
          max={petScales.length - 1}
          value={petScales.indexOf(value)}
          aria-valuetext={value + "%"}
          aria-label={appearanceMessages.pet.scale}
          aria-describedby={id + "-description"}
          aria-disabled={busy || undefined}
          disabled={disabled}
          onInput={(event) => {
            if (busy) {
              event.currentTarget.valueAsNumber = petScales.indexOf(value);
              return;
            }
            setDraft(petScales[event.currentTarget.valueAsNumber]);
          }}
        />
        <span aria-hidden="true">{value}%</span>
      </span>
    </div>
  );
}

function PetPreview({ petKey, name }: { petKey: string; name: string }) {
  const [sprite, setSprite] = useState<string>();
  useEffect(() => {
    let current = true;
    void getDesktopPetPreview(petKey).then(
      (url) => {
        if (current) setSprite(url);
      },
      () => {
        if (current) setSprite("");
      },
    );
    return () => {
      current = false;
    };
  }, [petKey]);
  return (
    <figure className="settings-pet-preview">
      {sprite ? (
        <span aria-hidden="true">
          <img src={sprite} alt="" />
        </span>
      ) : sprite === undefined ? (
        <div className="settings-pet-preview-art">
          <LoadingSkeleton scene="pet-preview" label={appearanceMessages.pet.loadingPreview} />
        </div>
      ) : (
        <small role="status">{appearanceMessages.pet.previewUnavailable}</small>
      )}
      <figcaption>{name}</figcaption>
    </figure>
  );
}

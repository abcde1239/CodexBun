import { useState, type CSSProperties, type PointerEvent } from "react";
import { appearanceMessages } from "./appearanceLocale";

type Hsv = { hue: number; saturation: number; brightness: number };
const clamp = (value: number) => Math.max(0, Math.min(1, value));

function fromHex(hex: string, previousHue = 0): Hsv {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  const max = Math.max(r, g, b),
    delta = max - Math.min(r, g, b);
  if (!delta) return { hue: previousHue, saturation: 0, brightness: max };
  let sector = (r - g) / delta + 4;
  if (max === r) sector = (g - b) / delta;
  else if (max === g) sector = (b - r) / delta + 2;
  return { hue: (sector * 60 + 360) % 360, saturation: delta / max, brightness: max };
}

function toHex({ hue, saturation, brightness }: Hsv) {
  const channel = (offset: number) => {
    const k = (offset + hue / 60) % 6;
    const component = brightness * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
    return Math.round(component * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return "#" + channel(5) + channel(3) + channel(1);
}

export function ThemeSpectrum({
  initialColor,
  onChange,
}: {
  initialColor: string;
  onChange: (hex: string) => void;
}) {
  const [hsv, setHsv] = useState(() => fromHex(initialColor));
  const [input, setInput] = useState(initialColor.toUpperCase());
  function apply(next: Hsv) {
    setHsv(next);
    const hex = toHex(next);
    setInput(hex.toUpperCase());
    onChange(hex);
  }
  function sample(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    apply({
      ...hsv,
      saturation: clamp((event.clientX - box.left) / box.width),
      brightness: 1 - clamp((event.clientY - box.top) / box.height),
    });
  }
  return (
    <div className="theme-spectrum">
      <div
        className="theme-spectrum-field"
        role="group"
        aria-label={appearanceMessages.spectrum.saturationBrightness}
        style={{ backgroundColor: `hsl(${hsv.hue} 100% 50%)` }}
        onPointerDown={(event) => {
          if (
            !event.isPrimary ||
            event.button !== 0 ||
            event.currentTarget.closest("fieldset:disabled")
          )
            return;
          event.currentTarget.setPointerCapture(event.pointerId);
          sample(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) sample(event);
        }}
      >
        <span
          style={{
            left: hsv.saturation * 100 + "%",
            top: (1 - hsv.brightness) * 100 + "%",
            backgroundColor: toHex(hsv),
          }}
        />
      </div>
      <div className="theme-spectrum-channels">
        {(["hue", "saturation", "brightness"] as const).map((key) => {
          const isHue = key === "hue";
          const label = {
            hue: appearanceMessages.spectrum.hue,
            saturation: appearanceMessages.spectrum.saturation,
            brightness: appearanceMessages.spectrum.brightness,
          }[key];
          const maximum = isHue ? 360 : 100;
          const value = Math.round(isHue ? hsv.hue : hsv[key] * 100);
          const gradient = isHue
            ? "linear-gradient(to right, red, #ff0, #0f0, #0ff, #00f, #f0f, red)"
            : `linear-gradient(to right, ${toHex({ ...hsv, [key]: 0 })}, ${toHex({ ...hsv, [key]: 1 })})`;
          function update(n: number) {
            if (Number.isFinite(n))
              apply({ ...hsv, [key]: isHue ? Math.max(0, Math.min(360, n)) : clamp(n / 100) });
          }
          return (
            <div className="theme-spectrum-channel" key={key}>
              <span>{label}</span>
              <input
                type="range"
                aria-label={label}
                aria-valuetext={value + (isHue ? "°" : "%")}
                min={0}
                max={maximum}
                step={1}
                value={value}
                style={{ "--channel-gradient": gradient } as CSSProperties}
                onChange={(event) => update(event.currentTarget.valueAsNumber)}
              />
              <label>
                <input
                  type="number"
                  aria-label={appearanceMessages.colorValue(label)}
                  min={0}
                  max={maximum}
                  step={1}
                  value={value}
                  onChange={(event) => update(event.currentTarget.valueAsNumber)}
                />
                {isHue ? "°" : "%"}
              </label>
            </div>
          );
        })}
      </div>
      <div className="theme-spectrum-values">
        <label>
          HEX{" "}
          <input
            aria-label={appearanceMessages.spectrum.hex}
            value={input}
            maxLength={7}
            spellCheck={false}
            onChange={(event) => {
              const raw = event.currentTarget.value;
              setInput(raw);
              if (/^#?[0-9a-f]{6}$/i.test(raw)) {
                const hex = "#" + raw.replace(/^#/, "").toLowerCase();
                setHsv(fromHex(hex, hsv.hue));
                onChange(hex);
              }
            }}
            onBlur={() => setInput(toHex(hsv).toUpperCase())}
          />
        </label>
      </div>
    </div>
  );
}

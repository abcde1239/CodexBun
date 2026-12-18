export type WindowFrame = { x: number; y: number; width: number; height: number };

const startupSize = { width: 1600, height: 880 };

// Fit the outer frame proportionally to the work area in logical pixels
// without changing the renderer's scale.
export function windowsStartupFrame(workArea: WindowFrame): WindowFrame {
  const { x, y, width: availableWidth, height: availableHeight } = workArea;
  if (
    ![x, y, availableWidth, availableHeight].every(Number.isFinite) ||
    availableWidth <= 0 ||
    availableHeight <= 0
  ) {
    // Electrobun can return a zero work area if display information is unavailable.
    return { x: 48, y: 32, ...startupSize };
  }
  const scale = Math.min(
    1,
    availableWidth / startupSize.width,
    availableHeight / startupSize.height,
  );
  const width = Math.min(availableWidth, Math.round(startupSize.width * scale));
  const height = Math.min(availableHeight, Math.round(startupSize.height * scale));
  return {
    x: x + Math.round((availableWidth - width) / 2),
    y: y + Math.round((availableHeight - height) / 2),
    width,
    height,
  };
}

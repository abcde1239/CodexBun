import { useFonts } from "expo-font";

const fontFamily = "CodexBunComposerIcons";
// The TTF maps readable fallback characters to the shared resourceIconPaths outlines.
const source = { [fontFamily]: require("../../assets/composer-resource-icons.ttf") as number };

export function useComposerResourceFont() {
  const [loaded] = useFonts(source);
  return loaded ? fontFamily : undefined;
}

import { getItem } from "expo-secure-store";
import { installNativeLocaleReader } from "@codexbun/presentation/localePreference";

// Expo registers background tasks synchronously; load only the locale before their catalogs.
installNativeLocaleReader((key) => getItem(key));

export type ProviderProtocol = "responses" | "chat-completions";
export type ProviderProfile = {
  protocol?: ProviderProtocol;
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  models: string[];
};
export type ProviderSettings = { profiles: ProviderProfile[]; activeId: string | null };
export type ProviderChange = { settings: ProviderSettings; switched: boolean };
export type NewProvider = Omit<ProviderProfile, "id" | "models"> & { apiKey: string };
export type ProviderLookup = { id: string } | { baseUrl: string; apiKey: string };

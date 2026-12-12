import { create } from "zustand";
import { persist } from "zustand/middleware";
import { parseStoredSettings, type Overrides, type Provider, type StoredSettings } from "../../src/provider-options";
import type { Scenario } from "../../src/scenario.js";

export type MockScenario = Extract<Scenario, { mode: "simulation" }>;
type Settings = {
  mode: Scenario["mode"];
  request: string;
  scenario: MockScenario;
};

export const useSettings = create<Settings>(() => ({
  mode: "live",
  request: "",
  scenario: { mode: "simulation", example: "maya", day: "friday", environment: "production", approval: "missing" },
}));

type ProviderState = StoredSettings & {
  setProvider: (provider: Provider) => void;
  saveProfile: (provider: Provider, profile: Overrides) => void;
  clearKey: (provider: Provider) => void;
};

// The key lives in localStorage by design, so it is readable by scripts on this page; see the README.
export const useProviderSettings = create<ProviderState>()(persist(set => ({
  profiles: {},
  setProvider: provider => set({ provider }),
  saveProfile: (provider, profile) => set(state => ({ provider, profiles: { ...state.profiles, [provider]: profile } })),
  clearKey: provider => set(state => {
    const { apiKey: _removed, ...rest } = state.profiles[provider] ?? {};
    return { profiles: { ...state.profiles, [provider]: rest } };
  }),
}), {
  name: "recon.provider-settings", version: 1,
  partialize: ({ provider, profiles }) => ({ ...(provider && { provider }), profiles }),
  merge: (persisted, current) => ({ ...current, ...parseStoredSettings(persisted) }),
}));

export function activeRequestFields(): { provider?: Provider } & Overrides {
  const { provider, profiles } = useProviderSettings.getState();
  return provider ? { provider, ...profiles[provider] } : {};
}

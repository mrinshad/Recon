import { useMutation, useQuery } from "@tanstack/react-query";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { label } from "@/lib/labels";
import { useProviderSettings } from "@/store";
import { providerOptionsSchema, type Provider } from "../../../src/provider-options";

const modelsSchema = z.object({ models: z.array(z.object({ id: z.string(), label: z.string() })) });
type Draft = { provider?: Provider; apiKey: string; model: string; baseUrl: string };

async function fetchModels(provider: Provider, apiKey: string, baseUrl: string) {
  const response = await fetch("/api/models", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ provider, ...(apiKey && { apiKey }), ...(baseUrl && { baseUrl }) }),
  });
  const data: unknown = await response.json().catch(() => undefined);
  if (response.ok) return { provider, ...modelsSchema.parse(data) };
  const failure = data && typeof data === "object" && "failure" in data && typeof data.failure === "string" ? label(data.failure) : undefined;
  throw new Error(failure ?? "Could not list models.");
}

export function ProviderDialog() {
  const stored = useProviderSettings();
  const [open, setOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [draft, setDraft] = useState<Draft>({ apiKey: "", model: "", baseUrl: "" });
  const config = useQuery({
    queryKey: ["providers"], enabled: open,
    queryFn: async () => {
      const response = await fetch("/api/providers", { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("Provider settings unavailable.");
      return providerOptionsSchema.parse(await response.json());
    },
  });
  const models = useMutation({ mutationFn: (input: { provider: Provider; apiKey: string; baseUrl: string }) => fetchModels(input.provider, input.apiKey, input.baseUrl) });
  const provider = draft.provider ?? stored.provider ?? config.data?.selected;
  const option = config.data?.options.find(item => item.id === provider);
  // A result only counts for the provider that was selected when it was requested.
  const result = models.data;
  const fetched = result && result.provider === provider ? result.models : undefined;

  function choose(next: Provider) {
    const profile = stored.profiles[next] ?? {};
    models.reset();
    setDraft({ provider: next, apiKey: profile.apiKey ?? "", model: profile.model ?? "", baseUrl: profile.baseUrl ?? "" });
  }
  useEffect(() => {
    if (open) choose(stored.provider ?? config.data?.selected ?? "codex");
    // Reload the draft when the dialog opens, not on each store write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, config.data?.selected]);

  function fetchList() {
    if (!provider) return;
    models.mutate({ provider, apiKey: draft.apiKey.trim(), baseUrl: draft.baseUrl.trim() }, {
      onSuccess: result => setDraft(current => current.provider === result.provider && !result.models.some(item => item.id === current.model)
        ? { ...current, model: "" } : current),
    });
  }
  const ids = fetched?.map(item => item.id) ?? (draft.model ? [draft.model] : []);
  const modelChoices = fetched ?? ids.map(id => ({ id, label: id }));
  const needsModel = fetched !== undefined && !draft.model;

  function save() {
    if (!provider) return;
    stored.saveProfile(provider, {
      ...(draft.model && { model: draft.model }), ...(draft.apiKey.trim() && { apiKey: draft.apiKey.trim() }),
      ...(draft.baseUrl.trim() && { baseUrl: draft.baseUrl.trim() }),
    });
    setOpen(false);
  }

  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button variant="outline" size="sm">Settings</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>AI provider</DialogTitle>
        <DialogDescription>Your key stays in this browser and is sent only to the local Recon server.</DialogDescription>
      </DialogHeader>
      {config.isPending && <div className="grid gap-3" role="status" aria-label="Loading providers">
        <Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" />
      </div>}
      {config.isError && <Alert variant="destructive"><AlertDescription>Could not load provider settings.</AlertDescription></Alert>}
      {config.data && provider && <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (!needsModel) save(); }}>
        <div className="grid gap-1.5">
          <Label htmlFor="provider-select">Provider</Label>
          <Select value={provider} onValueChange={value => choose(value as Provider)}>
            <SelectTrigger id="provider-select" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{config.data.options.map(item => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
          {option && <p className="text-xs text-muted-foreground">{option.setup}</p>}
        </div>
        {provider === "compatible" && <div className="grid gap-1.5">
          <Label htmlFor="provider-base-url">Base URL</Label>
          <Input id="provider-base-url" type="url" placeholder="http://127.0.0.1:11434/v1" value={draft.baseUrl}
            onChange={event => setDraft({ ...draft, baseUrl: event.target.value })} />
        </div>}
        {provider !== "codex" && <div className="grid gap-1.5">
          <Label htmlFor="provider-key">API key</Label>
          <div className="flex gap-2">
            <Input id="provider-key" type={showKey ? "text" : "password"} autoComplete="off" spellCheck={false}
              placeholder="Uses the key in .env when empty" value={draft.apiKey}
              onChange={event => { models.reset(); setDraft({ ...draft, apiKey: event.target.value }); }} />
            <Button type="button" variant="outline" size="icon" aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey(!showKey)}>
              {showKey ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            </Button>
          </div>
          {stored.profiles[provider]?.apiKey && <Button type="button" variant="link" size="sm" className="justify-self-start px-0"
            onClick={() => { stored.clearKey(provider); setDraft({ ...draft, apiKey: "" }); models.reset(); }}>Remove saved key</Button>}
        </div>}
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="provider-model">Model</Label>
            {provider !== "codex" && <Button type="button" variant="outline" size="sm" onClick={fetchList}
              disabled={models.isPending || (provider === "compatible" && !draft.baseUrl.trim())}>
              {models.isPending && <Spinner aria-hidden />}{models.isPending ? "Fetching…" : "Fetch models"}
            </Button>}
          </div>
          {models.isPending ? <Skeleton className="h-9 w-full" /> :
            <Select value={draft.model || undefined} onValueChange={model => setDraft({ ...draft, model })} disabled={modelChoices.length === 0}>
              <SelectTrigger id="provider-model" className="w-full"><SelectValue placeholder={modelChoices.length ? "Choose a model" : "Fetch models to choose one"} /></SelectTrigger>
              <SelectContent>{modelChoices.map(item => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
            </Select>}
          {option && !fetched && <p className="text-xs text-muted-foreground">Default: {option.model || "none set"}</p>}
          {needsModel && <p role="status" className="text-xs text-muted-foreground">Choose a model from this key's list.</p>}
          {models.isError && models.variables?.provider === provider && <Alert variant="destructive"><AlertDescription>{models.error.message}</AlertDescription></Alert>}
        </div>
        <DialogFooter>
          <Button type="submit" disabled={needsModel || models.isPending}>Save</Button>
        </DialogFooter>
      </form>}
    </DialogContent>
  </Dialog>;
}

import { useState, useEffect } from "react";
import {
  useGetAdminStatus,
  getGetAdminStatusQueryKey,
  useTriggerRefresh,
  useGetLastUpdate,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import {
  Database,
  RefreshCw,
  Server,
  Activity,
  CheckCircle2,
  XCircle,
  Play,
  Square,
  Timer,
  KeyRound,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";

const INTERVAL_OPTIONS = [
  { label: "15 min", value: 15 },
  { label: "30 min", value: 30 },
  { label: "1 hour", value: 60 },
  { label: "2 hours", value: 120 },
  { label: "6 hours", value: 360 },
  { label: "12 hours", value: 720 },
  { label: "24 hours", value: 1440 },
];

function useCountdown(targetIso: string | null) {
  const [remaining, setRemaining] = useState("");
  useEffect(() => {
    if (!targetIso) {
      setRemaining("");
      return;
    }
    const tick = () => {
      const diff = new Date(targetIso).getTime() - Date.now();
      if (diff <= 0) {
        setRemaining("Now");
        return;
      }
      const h = Math.floor(diff / 3_600_000);
      const m = Math.floor((diff % 3_600_000) / 60_000);
      const s = Math.floor((diff % 60_000) / 1000);
      setRemaining(
        h > 0
          ? `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`
          : `${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`,
      );
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [targetIso]);
  return remaining;
}

export default function Admin() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedInterval, setSelectedInterval] = useState(30);
  const [adminKey, setAdminKey] = useState("");

  const {
    data: status,
    isLoading: isLoadingStatus,
    refetch: refetchStatus,
  } = useGetAdminStatus({ query: { queryKey: getGetAdminStatusQueryKey(), refetchInterval: 5000 } });
  const {
    data: lastUpdate,
    isLoading: isLoadingUpdate,
    refetch: refetchLastUpdate,
  } = useGetLastUpdate({ query: { refetchInterval: 5000, queryKey: ["last-update"] } });

  const countdown = useCountdown((status as { nextRefresh?: string | null })?.nextRefresh ?? null);

  const refreshMutation = useTriggerRefresh({
    request: adminKey.trim() ? { headers: { "X-Admin-Key": adminKey.trim() } } : undefined,
    mutation: {
      onSuccess: (data) => {
        toast({ title: "Sync Started", description: data.message });
        queryClient.invalidateQueries({ queryKey: getGetAdminStatusQueryKey() });
        setTimeout(() => {
          refetchStatus();
          refetchLastUpdate();
        }, 3000);
      },
      onError: (error: unknown) => {
        const errObj = error as { data?: { error?: string; message?: string }; message?: string };
        const errorMsg =
          errObj?.data?.error ||
          errObj?.data?.message ||
          errObj?.message ||
          "An unknown error occurred during sync.";
        toast({
          title: "Refresh Failed",
          description: errorMsg,
          variant: "destructive",
        });
      },
    },
  });

  const [schedulerPending, setSchedulerPending] = useState(false);

  const getBaseApiUrl = () =>
    (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, "") || "";

  const toggleScheduler = async (enable: boolean) => {
    setSchedulerPending(true);
    try {
      const baseUrl = getBaseApiUrl();
      const headers: Record<string, string> = {};
      if (adminKey.trim()) {
        headers["X-Admin-Key"] = adminKey.trim();
      }
      if (enable) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(
        `${baseUrl}/api/admin/scheduler/${enable ? "enable" : "disable"}`,
        enable
          ? {
              method: "POST",
              headers,
              body: JSON.stringify({ intervalMinutes: selectedInterval }),
            }
          : { method: "POST", headers },
      );
      const contentType = res.headers.get("content-type");
      if (contentType && contentType.includes("text/html")) {
        throw new Error(
          "Received HTML response instead of JSON. Ensure VITE_API_URL environment variable is set or proxy redirect rule is active.",
        );
      }
      const rawText = await res.text();
      let data: { error?: string; message?: string } = {};
      if (rawText.trim()) {
        try {
          data = JSON.parse(rawText);
        } catch {
          throw new Error(`Invalid response format from server: ${rawText.slice(0, 100)}`);
        }
      }
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast({
        title: enable ? "Auto-Sync Enabled" : "Auto-Sync Disabled",
        description: data.message || (enable ? "Auto sync schedule updated." : "Auto sync stopped."),
      });
      refetchStatus();
    } catch (e: unknown) {
      toast({
        title: "Auto-Sync Error",
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    } finally {
      setSchedulerPending(false);
    }
  };

  const isLoading = isLoadingStatus || isLoadingUpdate;
  const typedStatus = status as {
    schedulerRunning?: boolean;
    isRefreshing?: boolean;
    schedulerIntervalMinutes?: number;
    apiHealth?: string;
    lastRefresh?: string | null;
    dataSourceStatus?: Record<string, string>;
  } | undefined;
  const schedulerRunning = typedStatus?.schedulerRunning ?? false;
  const isRefreshing = typedStatus?.isRefreshing ?? false;
  const currentInterval = typedStatus?.schedulerIntervalMinutes ?? selectedInterval;

  return (
    <div className="space-y-5 max-w-5xl mx-auto w-full">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">System Administration</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            CelesTrak telemetry ingestion and periodic background scheduler
          </p>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
          <div className="relative sm:w-52">
            <KeyRound className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
            <Input
              type="password"
              value={adminKey}
              onChange={(e) => setAdminKey(e.target.value)}
              placeholder="X-Admin-Key"
              aria-label="Admin API Key"
              autoComplete="off"
              className="h-9 pl-8 text-xs font-mono"
            />
          </div>
          <Button
            onClick={() => refreshMutation.mutate(undefined as never)}
            disabled={refreshMutation.isPending || isRefreshing}
            size="sm"
            className="gap-2 h-9 px-4 w-full sm:w-auto"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshMutation.isPending || isRefreshing ? "animate-spin" : ""}`}
            />
            {refreshMutation.isPending || isRefreshing ? "Syncing..." : "Sync Data Now"}
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
          <Skeleton className="h-[180px] w-full rounded-md md:col-span-2" />
          <Skeleton className="h-[180px] w-full rounded-md" />
          <Skeleton className="h-[180px] w-full rounded-md" />
        </div>
      ) : (
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
          <Card className="md:col-span-2 border-border">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
                <Timer className="w-4 h-4 text-primary" />
                Auto-Sync Scheduler
              </CardTitle>
              <CardDescription className="text-xs">
                Configure periodic telemetry updates from CelesTrak GP orbital elements
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col lg:flex-row gap-5 items-start lg:items-center">
                <div className="flex items-center gap-3 min-w-[180px]">
                  <div
                    className={`w-2.5 h-2.5 rounded-full ${
                      schedulerRunning ? "bg-emerald-500" : "bg-muted-foreground/50"
                    }`}
                  />
                  <div>
                    <div className="font-medium text-sm">
                      {schedulerRunning ? "Scheduler Active" : "Scheduler Stopped"}
                    </div>
                    {schedulerRunning && countdown ? (
                      <div className="text-xs text-muted-foreground font-mono">
                        Next sync: <span className="text-foreground font-semibold">{countdown}</span>
                      </div>
                    ) : (
                      <div className="text-xs text-muted-foreground">Manual trigger only</div>
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5 flex-1 w-full">
                  <label className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider">
                    Sync Interval
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {INTERVAL_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setSelectedInterval(opt.value)}
                        className={`px-2.5 py-1.5 rounded text-xs font-mono border transition-colors ${
                          selectedInterval === opt.value
                            ? "bg-primary text-primary-foreground border-primary font-medium"
                            : "bg-muted/30 text-muted-foreground border-border hover:text-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {schedulerRunning && (
                    <p className="text-xs text-muted-foreground mt-1 font-mono">
                      Active interval:{" "}
                      <span className="text-foreground font-medium">
                        {INTERVAL_OPTIONS.find((o) => o.value === currentInterval)?.label ??
                          `${currentInterval} min`}
                      </span>
                    </p>
                  )}
                </div>

                <div className="w-full lg:w-auto">
                  {schedulerRunning ? (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => toggleScheduler(false)}
                      disabled={schedulerPending}
                      className="gap-2 h-9 w-full lg:w-[150px]"
                    >
                      <Square className="w-3.5 h-3.5" />
                      {schedulerPending ? "Stopping..." : "Stop Auto-Sync"}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => toggleScheduler(true)}
                      disabled={schedulerPending}
                      className="gap-2 h-9 w-full lg:w-[150px]"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {schedulerPending ? "Starting..." : "Start Auto-Sync"}
                    </Button>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-border">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
                <Activity className="w-4 h-4 text-primary" />
                API & Backend Health
              </CardTitle>
            </CardHeader>
            <CardContent className="divide-y divide-border text-sm">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-muted-foreground text-xs">Core Service</span>
                <Badge
                  variant="outline"
                  className={`font-mono text-[10px] uppercase gap-1 ${
                    typedStatus?.apiHealth === "ok"
                      ? "text-emerald-400 border-emerald-500/30 bg-emerald-500/10"
                      : "text-red-400 border-red-500/30 bg-red-500/10"
                  }`}
                >
                  {typedStatus?.apiHealth === "ok" ? (
                    <>
                      <CheckCircle2 className="w-3 h-3" /> OK
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3 h-3" /> Error
                    </>
                  )}
                </Badge>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-muted-foreground text-xs">Sync In Progress</span>
                <Badge variant="outline" className="font-mono text-[10px] uppercase">
                  {isRefreshing ? "Running" : "Idle"}
                </Badge>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-muted-foreground text-xs">Last Ingestion</span>
                <span className="font-mono text-xs text-foreground">
                  {typedStatus?.lastRefresh ? new Date(typedStatus.lastRefresh).toLocaleString() : "Never"}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card className="border-border">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
                <Database className="w-4 h-4 text-primary" />
                Orbital Database
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {[
                  { label: "Satellites", value: lastUpdate?.satelliteCount ?? 0 },
                  { label: "Debris", value: lastUpdate?.debrisCount ?? 0 },
                  { label: "Rocket Bodies", value: lastUpdate?.rocketBodyCount ?? 0 },
                  { label: "Unknown", value: lastUpdate?.unknownCount ?? 0 },
                  {
                    label: "Total Records",
                    value:
                      lastUpdate?.totalCatalogObjects ??
                      (lastUpdate?.satelliteCount ?? 0) +
                        (lastUpdate?.debrisCount ?? 0) +
                        (lastUpdate?.rocketBodyCount ?? 0) +
                        (lastUpdate?.unknownCount ?? 0),
                  },
                ].map(({ label, value }) => (
                  <div key={label} className="bg-muted/30 p-3 rounded border border-border">
                    <div className="text-[10px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                      {label}
                    </div>
                    <div className="text-xl font-semibold font-mono text-foreground">
                      {value.toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="md:col-span-2 border-border">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
                <Server className="w-4 h-4 text-primary" />
                Upstream CelesTrak Feeds
              </CardTitle>
              <CardDescription className="text-xs">Configured GP element endpoints</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="divide-y divide-border border border-border rounded-md">
                {Object.entries(typedStatus?.dataSourceStatus ?? {}).map(([source, src]) => {
                  const state = String(src).toLowerCase();
                  const dotColor =
                    state === "connected"
                      ? "bg-emerald-500"
                      : state === "stale"
                        ? "bg-amber-500"
                        : "bg-red-500";
                  const badgeStyle =
                    state === "connected"
                      ? "text-emerald-400 border-emerald-500/30 bg-emerald-500/10"
                      : state === "stale"
                        ? "text-amber-400 border-amber-500/30 bg-amber-500/10"
                        : "text-red-400 border-red-500/30 bg-red-500/10";
                  return (
                    <div
                      key={source}
                      className="flex flex-col sm:flex-row sm:items-center justify-between px-3.5 py-2.5 gap-2"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                        <span className="font-mono text-xs text-foreground">{source}</span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-muted-foreground">
                        <Badge
                          variant="outline"
                          className={`font-mono text-[10px] uppercase ${badgeStyle}`}
                        >
                          {state}
                        </Badge>
                        <span className="font-mono text-[11px]">
                          {typedStatus?.lastRefresh
                            ? new Date(typedStatus.lastRefresh).toLocaleTimeString()
                            : "Never"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

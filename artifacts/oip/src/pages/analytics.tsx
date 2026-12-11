import { useQuery } from "@tanstack/react-query";
import {
  useGetCongestionData,
  getGetCongestionDataQueryKey,
  useGetOrbitDistribution,
  getGetOrbitDistributionQueryKey,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { RotateCcw } from "lucide-react";

interface HistoricalAnalyticsResponse {
  methodologyVersion: string;
  snapshotCount: number;
  insufficientData: boolean;
  trendAvailable: boolean;
  message: string | null;
  populationSeries: Array<{
    snapshotTime: string;
    totalObjectCount: number;
    payloadCount: number;
    debrisCount: number;
    rocketBodyCount: number;
    unknownCount: number;
  }>;
  latestShellDistribution: Array<{
    shellLabel: string;
    totalObjectCount: number;
    payloadCount: number;
    debrisCount: number;
    rocketBodyCount: number;
    unknownCount: number;
  }>;
  tleUpdateStats: {
    totalRecords: number;
    distinctObjects: number;
    updatesLast24h: number;
    updatesLast7d: number;
  } | null;
  anomalyFrequency: {
    totalEvents: number;
    suspectedEvents: number;
    confirmedEvents: number;
  };
}

function getApiBase(): string {
  const raw =
    (import.meta.env.VITE_API_URL as string | undefined) ||
    (import.meta.env.VITE_API_BASE_URL as string | undefined) ||
    "";
  return raw.replace(/\/+$/, "");
}
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
  AreaChart,
  Area,
} from "recharts";

const ORBIT_COLORS: Record<string, string> = {
  LEO: "#0ea5e9",
  MEO: "#8b5cf6",
  GEO: "#eab308",
  HEO: "#22c55e",
  "Debris/R-Bodies": "#ef4444",
  Unknown: "#64748b",
};
const FALLBACK_COLORS = ["#0ea5e9", "#8b5cf6", "#eab308", "#22c55e", "#ef4444", "#64748b"];

function formatShortDate(val: string) {
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val ?? "");
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export default function Analytics() {
  const {
    data: congestion,
    isLoading: isLoadingCongestion,
    isError: isCongestionError,
    refetch: refetchCongestion,
  } = useGetCongestionData({ query: { queryKey: getGetCongestionDataQueryKey() } });

  const {
    data: distribution,
    isLoading: isLoadingDist,
    isError: isDistError,
    refetch: refetchDist,
  } = useGetOrbitDistribution({ query: { queryKey: getGetOrbitDistributionQueryKey() } });

  const {
    data: historicalAnalytics,
    isLoading: isLoadingHistorical,
    isError: isHistoricalError,
    refetch: refetchHistorical,
  } = useQuery<HistoricalAnalyticsResponse>({
    queryKey: ["historical-analytics"],
    queryFn: async () => {
      const res = await fetch(`${getApiBase()}/api/analytics/historical`);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return res.json();
    },
  });

  const isLoading = isLoadingCongestion || isLoadingDist;
  const isError = isCongestionError || isDistError;

  if (isLoading) {
    return (
      <div className="space-y-5 w-full max-w-full">
        <div>
          <Skeleton className="h-7 w-48 mb-2" />
          <Skeleton className="h-4 w-72" />
        </div>
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
          <Skeleton className="h-[360px] w-full rounded-md" />
          <Skeleton className="h-[360px] w-full rounded-md" />
          <Skeleton className="h-[320px] w-full rounded-md md:col-span-2" />
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <Card className="p-8 border-border text-center space-y-3">
        <p className="text-sm text-muted-foreground">Failed to load orbital congestion analytics.</p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            refetchCongestion();
            refetchDist();
          }}
          className="gap-1.5"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Retry
        </Button>
      </Card>
    );
  }

  const altitudeBands = Array.isArray(congestion?.altitudeBands) ? congestion.altitudeBands : [];
  const historyPoints = Array.isArray(congestion?.history) ? congestion.history : [];
  const shells = Array.isArray(congestion?.shells) ? congestion.shells : [];
  const raanDist = congestion?.raanDistribution ?? null;
  const orbitDist = Array.isArray(distribution) ? distribution : [];

  if (!congestion && orbitDist.length === 0) {
    return (
      <div className="text-center py-12 text-sm text-muted-foreground font-mono border border-border rounded-md bg-card">
        No analytics data available. Sync catalog telemetry from Admin.
      </div>
    );
  }

  return (
    <div className="space-y-5 w-full max-w-full">
      <div>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Orbital Congestion & Analytics</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
          Spatial density distribution across altitude shells, orbital regimes, and ingestion history
        </p>
      </div>

      <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
        {/* Congestion Bar Chart */}
        <Card className="min-w-0 overflow-hidden border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base font-semibold">SMA Altitude Shell Population</CardTitle>
            <CardDescription className="text-xs">
              Deduplicated catalog objects grouped by semi-major-axis altitude vs perigee/apogee shell crossings
            </CardDescription>
          </CardHeader>
          <CardContent className="h-[320px] sm:h-[380px] p-2 min-w-0">
            {altitudeBands.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-muted-foreground font-mono">
                No altitude distribution data available.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={altitudeBands}
                  layout="vertical"
                  margin={{ top: 8, right: 16, left: 4, bottom: 8 }}
                >
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="hsl(var(--border))" />
                  <XAxis
                    type="number"
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    dataKey="label"
                    type="category"
                    width={96}
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      borderColor: "hsl(var(--border))",
                      color: "hsl(var(--foreground))",
                      borderRadius: "6px",
                      fontSize: "12px",
                    }}
                    itemStyle={{ color: "hsl(var(--primary))" }}
                    cursor={{ fill: "hsl(var(--muted) / 0.4)" }}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Bar dataKey="count" name="SMA Shell Objects" fill="hsl(var(--primary))" radius={[0, 3, 3, 0]} />
                  <Bar dataKey="crossingCount" name="Path Crossings" fill="#8b5cf6" radius={[0, 3, 3, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        {/* Orbit Type Distribution Pie Chart */}
        <Card className="min-w-0 overflow-hidden border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base font-semibold">Orbit Type Distribution</CardTitle>
            <CardDescription className="text-xs">Proportional breakdown of tracked orbital objects</CardDescription>
          </CardHeader>
          <CardContent className="h-[320px] sm:h-[380px] p-2 min-w-0">
            {orbitDist.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-muted-foreground font-mono">
                No orbit regime data available.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart margin={{ top: 10, right: 10, bottom: 10, left: 10 }}>
                  <Pie
                    data={orbitDist}
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={100}
                    paddingAngle={2}
                    dataKey="count"
                    nameKey="orbitType"
                  >
                    {orbitDist.map((entry, index) => (
                      <Cell
                        key={`cell-${entry.orbitType}-${index}`}
                        fill={ORBIT_COLORS[entry.orbitType] ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      borderColor: "hsl(var(--border))",
                      borderRadius: "6px",
                      fontSize: "12px",
                    }}
                    itemStyle={{ color: "hsl(var(--foreground))" }}
                    formatter={(value: unknown, name: string, item: { payload?: { percentage?: number; payload?: { percentage?: number } } }) => {
                      const pct = item?.payload?.percentage ?? item?.payload?.payload?.percentage;
                      const formattedPct = typeof pct === "number" && Number.isFinite(pct) ? ` (${pct.toFixed(1)}%)` : "";
                      return [`${Number(value ?? 0).toLocaleString()}${formattedPct}`, name];
                    }}
                  />
                  <Legend verticalAlign="bottom" height={36} wrapperStyle={{ fontSize: "11px", paddingTop: "8px" }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        {/* Congestion History Chart */}
        <Card className="md:col-span-2 min-w-0 overflow-hidden border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base font-semibold">Tracked Population History</CardTitle>
            <CardDescription className="text-xs">
              Historical snapshot count of active spacecraft and debris across catalog syncs
            </CardDescription>
          </CardHeader>
          <CardContent className="h-[280px] sm:h-[340px] p-2 min-w-0">
            {historyPoints.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-muted-foreground font-mono">
                No historical congestion snapshots recorded yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={historyPoints} margin={{ top: 10, right: 20, left: 0, bottom: 5 }}>
                  <defs>
                    <linearGradient id="colorSat" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="colorDeb" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#ef4444" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="date"
                    tickFormatter={formatShortDate}
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    width={55}
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      borderColor: "hsl(var(--border))",
                      borderRadius: "6px",
                      fontSize: "12px",
                    }}
                    labelFormatter={(val) => formatShortDate(String(val ?? ""))}
                  />
                  <Legend verticalAlign="bottom" height={32} wrapperStyle={{ fontSize: "11px" }} />
                  <Area
                    type="monotone"
                    dataKey="satellites"
                    name="Satellites"
                    stroke="#0ea5e9"
                    fillOpacity={1}
                    fill="url(#colorSat)"
                    stackId="1"
                  />
                  <Area
                    type="monotone"
                    dataKey="debris"
                    name="Debris / R-Bodies"
                    stroke="#ef4444"
                    fillOpacity={1}
                    fill="url(#colorDeb)"
                    stackId="1"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        {/* Append-only Altitude Shell Snapshots (Phase 2) */}
        <Card className="min-w-0 overflow-hidden border-border">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <CardTitle className="text-sm sm:text-base font-semibold">
                  SMA Altitude Shell Census
                </CardTitle>
                <CardDescription className="text-xs">
                  Deduplicated 5-class population by semi-major-axis altitude shell
                </CardDescription>
              </div>
              {historicalAnalytics && (
                <Badge variant="outline" className="text-[10px] font-mono">
                  {historicalAnalytics.methodologyVersion}
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="h-[280px] sm:h-[340px] p-2 min-w-0">
            {isLoadingHistorical ? (
              <div className="h-full flex items-center justify-center">
                <Skeleton className="h-5/6 w-11/12" />
              </div>
            ) : isHistoricalError ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <span>Unable to load shell snapshot analytics.</span>
                <Button size="sm" variant="outline" onClick={() => refetchHistorical()}>
                  Retry
                </Button>
              </div>
            ) : !historicalAnalytics || historicalAnalytics.snapshotCount === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-muted-foreground font-mono text-center px-4">
                Historical data is still accumulating.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={historicalAnalytics.latestShellDistribution}
                  margin={{ top: 10, right: 16, left: 0, bottom: 16 }}
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="shellLabel"
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    width={45}
                    tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "hsl(var(--card))",
                      borderColor: "hsl(var(--border))",
                      borderRadius: "6px",
                      fontSize: "12px",
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Bar dataKey="payloadCount" stackId="shell" name="Payload" fill="#0ea5e9" />
                  <Bar dataKey="debrisCount" stackId="shell" name="Debris" fill="#ef4444" />
                  <Bar dataKey="rocketBodyCount" stackId="shell" name="Rocket Body" fill="#eab308" />
                  <Bar dataKey="unknownCount" stackId="shell" name="Unknown" fill="#64748b" />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        {/* Append-only Historical Trends & Anomaly Summary */}
        <Card className="min-w-0 overflow-hidden border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base font-semibold">
              Historical Catalog & Anomaly Ledger
            </CardTitle>
            <CardDescription className="text-xs">
              Genuine time-series snapshots and rule-based orbital change flags
            </CardDescription>
          </CardHeader>
          <CardContent className="h-[280px] sm:h-[340px] p-3 min-w-0 flex flex-col justify-between">
            {isLoadingHistorical ? (
              <Skeleton className="h-full w-full" />
            ) : isHistoricalError ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <span>Unable to load historical catalog statistics.</span>
                <Button size="sm" variant="outline" onClick={() => refetchHistorical()}>
                  Retry
                </Button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                  <div className="p-2.5 rounded-md border border-border bg-muted/20">
                    <div className="text-muted-foreground text-[10px]">SNAPSHOTS</div>
                    <div className="text-base font-semibold mt-0.5">
                      {historicalAnalytics?.snapshotCount ?? 0}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-md border border-border bg-muted/20">
                    <div className="text-muted-foreground text-[10px]">TLE UPDATES (24H)</div>
                    <div className="text-base font-semibold mt-0.5">
                      {historicalAnalytics?.tleUpdateStats
                        ? historicalAnalytics.tleUpdateStats.updatesLast24h.toLocaleString()
                        : "N/A"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-md border border-border bg-muted/20">
                    <div className="text-muted-foreground text-[10px]">TRACKED IN HISTORY</div>
                    <div className="text-base font-semibold mt-0.5">
                      {historicalAnalytics?.tleUpdateStats
                        ? historicalAnalytics.tleUpdateStats.distinctObjects.toLocaleString()
                        : "N/A"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-md border border-border bg-muted/20">
                    <div className="text-muted-foreground text-[10px]">SUSPECTED ANOMALIES</div>
                    <div className="text-base font-semibold mt-0.5">
                      {historicalAnalytics?.anomalyFrequency.suspectedEvents ?? 0}
                    </div>
                  </div>
                </div>

                {!historicalAnalytics || historicalAnalytics.insufficientData ? (
                  <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground font-mono text-center px-4">
                    {historicalAnalytics?.message ?? "Historical data is still accumulating."}
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 mt-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={historicalAnalytics.populationSeries}
                        margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                        <XAxis
                          dataKey="snapshotTime"
                          tickFormatter={formatShortDate}
                          tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <YAxis
                          width={45}
                          tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "hsl(var(--card))",
                            borderColor: "hsl(var(--border))",
                            borderRadius: "6px",
                            fontSize: "12px",
                          }}
                          labelFormatter={(val) => new Date(String(val ?? "")).toUTCString()}
                        />
                        <Area
                          type="monotone"
                          dataKey="payloadCount"
                          name="Payload"
                          stroke="#0ea5e9"
                          fill="#0ea5e9"
                          fillOpacity={0.2}
                          stackId="pop"
                        />
                        <Area
                          type="monotone"
                          dataKey="debrisCount"
                          name="Debris"
                          stroke="#ef4444"
                          fill="#ef4444"
                          fillOpacity={0.2}
                          stackId="pop"
                        />
                        <Area
                          type="monotone"
                          dataKey="rocketBodyCount"
                          name="Rocket Body"
                          stroke="#eab308"
                          fill="#eab308"
                          fillOpacity={0.2}
                          stackId="pop"
                        />
                        <Area
                          type="monotone"
                          dataKey="unknownCount"
                          name="Unknown"
                          stroke="#64748b"
                          fill="#64748b"
                          fillOpacity={0.2}
                          stackId="pop"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>

        {/* Deterministic Volumetric Shell Density & Circular RAAN Orientation (Phase 2.3.2) */}
        <Card className="md:col-span-2 min-w-0 overflow-hidden border-border">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <CardTitle className="text-sm sm:text-base font-semibold">
                  Deterministic Shell Volumetric Density & RAAN Orientation
                </CardTitle>
                <CardDescription className="text-xs">
                  {congestion?.disclaimer ??
                    "Simplified spatial density proxy in objects per 10^6 km^3 (not a collision probability); open-ended >40,000 km shell omits volumetric density."}
                </CardDescription>
              </div>
              {congestion?.methodologyVersion && (
                <Badge variant="outline" className="text-[10px] font-mono">
                  {congestion.methodologyVersion}
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {shells.length === 0 ? (
              <div className="text-xs font-mono text-muted-foreground py-4 text-center">
                No valid orbital elements evaluated for volumetric shell breakdown.
              </div>
            ) : (
              <div className="w-full overflow-x-auto">
                <table className="w-full text-xs font-mono border-collapse">
                  <thead>
                    <tr className="border-b border-border text-muted-foreground text-left">
                      <th className="py-2 pr-3">Altitude Shell</th>
                      <th className="py-2 px-3 text-right">SMA Objects</th>
                      <th className="py-2 px-3 text-right">Path Crossings</th>
                      <th className="py-2 pl-3 text-right">Spatial Density (obj / 10^6 km^3)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shells.map((s) => (
                      <tr key={s.shellLabel} className="border-b border-border/50">
                        <td className="py-1.5 pr-3 text-foreground">{s.shellLabel}</td>
                        <td className="py-1.5 px-3 text-right">{s.objectCount.toLocaleString()}</td>
                        <td className="py-1.5 px-3 text-right">{s.crossingObjectCount.toLocaleString()}</td>
                        <td className="py-1.5 pl-3 text-right">
                          {s.volumetricDensityPerMillionKm3 !== null &&
                          s.volumetricDensityPerMillionKm3 !== undefined &&
                          Number.isFinite(s.volumetricDensityPerMillionKm3)
                            ? s.volumetricDensityPerMillionKm3.toExponential(3)
                            : "N/A (Unbounded)"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {raanDist && (
              <div className="rounded-md border border-border bg-muted/20 p-3 text-xs font-mono space-y-1.5">
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span>
                    Circular Mean RAAN:{" "}
                    {raanDist.circularMeanDeg !== null && Number.isFinite(raanDist.circularMeanDeg)
                      ? `${raanDist.circularMeanDeg.toFixed(1)}°`
                      : "N/A"}
                  </span>
                  <span>
                    Mean Resultant Length (R):{" "}
                    {raanDist.meanResultantLength !== null && Number.isFinite(raanDist.meanResultantLength)
                      ? raanDist.meanResultantLength.toFixed(3)
                      : "N/A"}
                  </span>
                  <span>
                    Circular Variance:{" "}
                    {raanDist.circularVariance !== null && Number.isFinite(raanDist.circularVariance)
                      ? raanDist.circularVariance.toFixed(3)
                      : "N/A"}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground font-sans">{raanDist.limitation}</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

import { useGetAnalyticsOverview, getGetAnalyticsOverviewQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Satellite, Trash2, Rocket, AlertTriangle, AlertOctagon, Clock } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from "recharts";

const REGIME_COLORS = ["#0ea5e9", "#8b5cf6", "#eab308", "#22c55e", "#ef4444"];

export default function Dashboard() {
  const { data: overview, isLoading } = useGetAnalyticsOverview({
    query: { queryKey: getGetAnalyticsOverviewQueryKey() },
  });

  if (isLoading) {
    return (
      <div className="space-y-5 w-full max-w-full">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-6 w-44" />
        </div>
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          {[...Array(4)].map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-md" />
          ))}
        </div>
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
          <Skeleton className="h-[320px] rounded-md" />
          <Skeleton className="h-[320px] rounded-md" />
        </div>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="text-center py-12 text-sm text-muted-foreground font-mono border border-border rounded-md bg-card">
        No orbital telemetry available — trigger a CelesTrak sync from Admin.
      </div>
    );
  }

  const breakdown = Array.isArray(overview.orbitBreakdown) ? overview.orbitBreakdown : [];

  return (
    <div className="space-y-5 w-full max-w-full">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
            Mission Dashboard
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Catalog telemetry summary and orbital safety overview
          </p>
        </div>
        <div className="text-xs text-muted-foreground font-mono bg-card border border-border px-2.5 py-1.5 rounded flex items-center gap-2 self-start sm:self-auto">
          <Clock className="w-3.5 h-3.5 text-muted-foreground" />
          <span>
            Synced: {overview.lastRefresh ? new Date(overview.lastRefresh).toLocaleString() : "N/A"}
          </span>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-4 px-4">
            <CardTitle className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
              Active Satellites
            </CardTitle>
            <Satellite className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <div className="text-2xl font-semibold font-mono text-foreground">
              {overview.totalSatellites.toLocaleString()}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">Tracked operational payloads</p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-4 px-4">
            <CardTitle className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
              Debris Objects
            </CardTitle>
            <Trash2 className="h-4 w-4 text-amber-400" />
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <div className="text-2xl font-semibold font-mono text-foreground">
              {overview.totalDebris.toLocaleString()}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">Cataloged fragmentation debris</p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-4 px-4">
            <CardTitle className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
              Rocket Bodies
            </CardTitle>
            <Rocket className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <div className="text-2xl font-semibold font-mono text-foreground">
              {overview.totalRocketBodies.toLocaleString()}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">Spent upper & booster stages</p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-4 px-4">
            <CardTitle className="text-[11px] font-mono uppercase tracking-wider text-orange-400">
              High Risk Objects
            </CardTitle>
            <AlertTriangle className="h-4 w-4 text-orange-400" />
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <div className="text-2xl font-semibold font-mono text-orange-400">
              {overview.highRiskObjects.toLocaleString()}
            </div>
            {overview.criticalRiskObjects ? (
              <p className="text-[11px] text-red-400 mt-1 flex items-center gap-1 font-mono">
                <AlertOctagon className="w-3 h-3" />
                {overview.criticalRiskObjects} critical priority
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground mt-1">Objects flagged for screening</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Breakdown & Warnings */}
      <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
        <Card className="min-w-0 overflow-hidden border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base font-semibold">Orbit Distribution</CardTitle>
            <p className="text-xs text-muted-foreground">Tracked satellites by orbital regime</p>
          </CardHeader>
          <CardContent className="h-[280px] sm:h-[310px] p-2 min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart margin={{ top: 10, right: 10, bottom: 10, left: 10 }}>
                <Pie
                  data={breakdown}
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={78}
                  paddingAngle={3}
                  dataKey="count"
                  nameKey="orbitType"
                >
                  {breakdown.map((entry, index) => (
                    <Cell
                      key={`cell-${entry.orbitType}-${index}`}
                      fill={REGIME_COLORS[index % REGIME_COLORS.length]}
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
                />
                <Legend verticalAlign="bottom" height={36} wrapperStyle={{ fontSize: "11px", paddingTop: "8px" }} />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {overview.recentCollisionWarnings ? (
          <Card className="min-w-0 border-destructive/40 flex flex-col justify-between">
            <CardHeader className="pb-2">
              <CardTitle className="text-destructive flex items-center gap-2 text-sm sm:text-base font-semibold">
                <AlertOctagon className="w-4 h-4 shrink-0" />
                Active Conjunction Warnings
              </CardTitle>
              <p className="text-xs text-muted-foreground">
                High & critical close approaches currently flagged in screening
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="text-4xl font-semibold font-mono text-destructive">
                {overview.recentCollisionWarnings}
              </div>
              <div className="bg-destructive/5 border border-destructive/25 rounded-md p-3 text-xs space-y-1">
                <p className="font-mono font-semibold text-foreground uppercase text-[11px]">
                  Screening Advisory
                </p>
                <p className="text-muted-foreground leading-relaxed">
                  Conjunction pairs below screening thresholds require operator review. Open the
                  Collisions view to inspect miss distances and time of closest approach.
                </p>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card className="min-w-0 border-border flex flex-col justify-between">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm sm:text-base font-semibold">Space Traffic Status</CardTitle>
              <p className="text-xs text-muted-foreground">Automated conjunction screening state</p>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="text-2xl sm:text-3xl font-semibold font-mono text-emerald-400">
                NOMINAL
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Tracked orbital paths are evaluated using SGP4 propagation. No unmitigated critical
                conjunctions are currently logged.
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

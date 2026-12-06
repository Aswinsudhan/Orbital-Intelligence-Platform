import { useState } from "react";
import {
  useGetOrbitalForecast,
  getGetOrbitalForecastQueryKey,
  GetOrbitalForecastHorizon,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ComposedChart, Area, Line } from "recharts";
import { TrendingUp, RotateCcw } from "lucide-react";

function formatAxisDate(val: string) {
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val ?? "");
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export default function Forecast() {
  const [horizon, setHorizon] = useState<GetOrbitalForecastHorizon>("90d");

  const { data, isLoading, isError, refetch } = useGetOrbitalForecast(
    { horizon },
    { query: { queryKey: getGetOrbitalForecastQueryKey({ horizon }) } },
  );

  const dataPoints = Array.isArray(data?.dataPoints) ? data.dataPoints : [];

  return (
    <div className="space-y-5 w-full max-w-full">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Congestion Forecast</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Projected orbital object population over 30-day to 1-year horizons
          </p>
        </div>

        <ToggleGroup
          type="single"
          value={horizon}
          onValueChange={(v) => v && setHorizon(v as GetOrbitalForecastHorizon)}
          className="bg-card border border-border p-1 rounded-md self-start sm:self-auto"
        >
          <ToggleGroupItem value="30d" className="h-8 px-3 text-xs font-mono">
            30 Days
          </ToggleGroupItem>
          <ToggleGroupItem value="90d" className="h-8 px-3 text-xs font-mono">
            90 Days
          </ToggleGroupItem>
          <ToggleGroupItem value="1y" className="h-8 px-3 text-xs font-mono">
            1 Year
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Skeleton className="h-24 rounded-md" />
            <Skeleton className="h-24 rounded-md" />
            <Skeleton className="h-24 rounded-md" />
          </div>
          <Skeleton className="h-[380px] w-full rounded-md" />
        </div>
      ) : isError ? (
        <Card className="p-8 border-border text-center space-y-3">
          <p className="text-sm text-muted-foreground">Unable to load congestion forecast.</p>
          <Button size="sm" variant="outline" onClick={() => refetch()} className="gap-1.5">
            <RotateCcw className="w-3.5 h-3.5" />
            Retry
          </Button>
        </Card>
      ) : !data ? (
        <div className="text-center py-12 text-sm text-muted-foreground font-mono border border-border rounded-md bg-card">
          No forecast data available.
        </div>
      ) : (
        <div className="grid gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Card className="border-border">
              <CardContent className="p-4">
                <div className="text-[11px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                  Predicted Trend
                </div>
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-primary" />
                  <span className="text-xl font-semibold uppercase font-mono">{data.trend || "N/A"}</span>
                </div>
              </CardContent>
            </Card>
            <Card className="border-border">
              <CardContent className="p-4">
                <div className="text-[11px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                  Confidence
                </div>
                <div className="text-xl font-semibold font-mono text-foreground">
                  {(Number(data.confidence ?? 0) * 100).toFixed(1)}%
                </div>
              </CardContent>
            </Card>
            <Card className="border-border">
              <CardContent className="p-4">
                <div className="text-[11px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                  Horizon
                </div>
                <div className="text-xl font-semibold uppercase font-mono">{data.horizon || horizon}</div>
              </CardContent>
            </Card>
          </div>

          <Card className="min-w-0 overflow-hidden border-border">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm sm:text-base font-semibold">Projected Object Count</CardTitle>
              <CardDescription className="text-xs">
                Estimated total tracked objects with upper/lower uncertainty envelope
              </CardDescription>
            </CardHeader>
            <CardContent className="h-[340px] sm:h-[420px] p-2 min-w-0">
              {dataPoints.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-muted-foreground font-mono">
                  No forecast series available.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={dataPoints} margin={{ top: 15, right: 15, left: 0, bottom: 5 }}>
                    <defs>
                      <linearGradient id="confidenceBand" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.18} />
                        <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis
                      dataKey="date"
                      tickFormatter={formatAxisDate}
                      tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      domain={["auto", "auto"]}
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
                      labelFormatter={(val) => formatAxisDate(String(val ?? ""))}
                      formatter={(value: unknown, name: string) => [
                        <span key="val" className="font-mono">
                          {Number(value ?? 0).toLocaleString()}
                        </span>,
                        name === "predicted" ? "Predicted" : name === "upper" ? "Upper Bound" : "Lower Bound",
                      ]}
                    />
                    <Area type="monotone" dataKey="upper" stroke="none" fill="url(#confidenceBand)" name="upper" />
                    <Line
                      type="monotone"
                      dataKey="predicted"
                      stroke="hsl(var(--primary))"
                      strokeWidth={2}
                      dot={false}
                      name="predicted"
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

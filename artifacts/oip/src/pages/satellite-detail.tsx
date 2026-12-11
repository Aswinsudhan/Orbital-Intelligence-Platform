import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useGetSatellite, getGetSatelliteQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronLeft, AlertTriangle, ShieldCheck, AlertOctagon, Info } from "lucide-react";
import { Button } from "@/components/ui/button";

interface TleHistoryItem {
  id: number;
  epoch: string;
  sourceGroup: string;
  semiMajorAxisKm: number;
  eccentricity: number;
  inclination: number;
  bstar: number;
  validationStatus: string;
}

interface TleHistoryResponse {
  total: number;
  insufficientData: boolean;
  message?: string;
  records: TleHistoryItem[];
}

interface AnomalyHistoryResponse {
  total: number;
  insufficientData: boolean;
  message?: string;
  records: Array<{
    id: number;
    detectedAt: string;
    anomalyType: string;
    severity: string;
    verificationStatus: string;
    explanation: string;
  }>;
}

function getApiBase(): string {
  const raw =
    (import.meta.env.VITE_API_URL as string | undefined) ||
    (import.meta.env.VITE_API_BASE_URL as string | undefined) ||
    "";
  return raw.replace(/\/+$/, "");
}

export default function SatelliteDetail() {
  const { id } = useParams();
  const satId = parseInt(id || "0", 10);

  const { data: sat, isLoading } = useGetSatellite(satId, {
    query: {
      enabled: !!satId,
      queryKey: getGetSatelliteQueryKey(satId),
    },
  });

  const noradId = sat?.noradId;

  const {
    data: tleHistory,
    isLoading: isLoadingTleHistory,
    isError: isTleHistoryError,
  } = useQuery<TleHistoryResponse>({
    queryKey: ["tle-history", noradId],
    enabled: !!noradId,
    queryFn: async () => {
      const res = await fetch(`${getApiBase()}/api/history/tle/${noradId}?limit=10`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

  const {
    data: anomalyHistory,
    isLoading: isLoadingAnomalies,
    isError: isAnomaliesError,
  } = useQuery<AnomalyHistoryResponse>({
    queryKey: ["anomaly-history", noradId],
    enabled: !!noradId,
    queryFn: async () => {
      const res = await fetch(`${getApiBase()}/api/history/anomalies?noradId=${noradId}&limit=10`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-5 max-w-5xl mx-auto w-full">
        <Skeleton className="h-9 w-64" />
        <div className="grid gap-4 grid-cols-1 md:grid-cols-3">
          <div className="md:col-span-2 space-y-4">
            <Skeleton className="h-[280px] w-full rounded-md" />
          </div>
          <Skeleton className="h-[280px] w-full rounded-md" />
        </div>
      </div>
    );
  }

  if (!sat) {
    return (
      <div className="text-center py-20 space-y-4">
        <h2 className="text-lg font-semibold">Satellite record not found</h2>
        <Button asChild variant="outline" size="sm">
          <Link href="/satellites">Return to Catalog</Link>
        </Button>
      </div>
    );
  }

  const getRiskColor = (category?: string | null) => {
    switch (category?.toLowerCase()) {
      case "low":
        return "text-emerald-400 bg-emerald-500/10 border-emerald-500/25";
      case "medium":
        return "text-amber-400 bg-amber-500/10 border-amber-500/25";
      case "high":
        return "text-orange-400 bg-orange-500/10 border-orange-500/25";
      case "critical":
        return "text-red-400 bg-red-500/10 border-red-500/25";
      default:
        return "text-muted-foreground bg-muted border-border";
    }
  };

  const getRiskIcon = (category?: string | null) => {
    switch (category?.toLowerCase()) {
      case "low":
        return <ShieldCheck className="w-4 h-4 text-emerald-400" />;
      case "medium":
        return <Info className="w-4 h-4 text-amber-400" />;
      case "high":
        return <AlertTriangle className="w-4 h-4 text-orange-400" />;
      case "critical":
        return <AlertOctagon className="w-4 h-4 text-red-400" />;
      default:
        return <Info className="w-4 h-4 text-muted-foreground" />;
    }
  };

  return (
    <div className="space-y-5 max-w-5xl mx-auto w-full">
      <div className="flex items-start sm:items-center gap-3">
        <Button variant="outline" size="icon" asChild className="h-9 w-9 shrink-0">
          <Link href="/satellites">
            <ChevronLeft className="w-4 h-4" />
          </Link>
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight truncate">{sat.name}</h1>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <Badge variant="outline" className="font-mono text-primary border-primary/30 text-[11px]">
              NORAD #{sat.noradId}
            </Badge>
            <span className="text-[11px] text-muted-foreground font-mono">RECORD ID: {sat.id}</span>
          </div>
        </div>
      </div>

      <div className="grid gap-4 grid-cols-1 md:grid-cols-3">
        <div className="md:col-span-2">
          <Card className="border-border">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm sm:text-base font-semibold">Orbital Parameters</CardTitle>
              <CardDescription className="text-xs">
                State parameters derived from CelesTrak GP Two-Line Elements
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="bg-muted/30 p-3 rounded border border-border">
                  <div className="text-[10px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                    Orbit Regime
                  </div>
                  <div className="font-mono text-base font-semibold text-foreground">{sat.orbitType}</div>
                </div>
                <div className="bg-muted/30 p-3 rounded border border-border">
                  <div className="text-[10px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                    Altitude
                  </div>
                  <div className="font-mono text-base font-semibold text-foreground">
                    {sat.altitude != null ? `${sat.altitude.toFixed(1)} km` : "N/A"}
                  </div>
                </div>
                <div className="bg-muted/30 p-3 rounded border border-border">
                  <div className="text-[10px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                    Inclination
                  </div>
                  <div className="font-mono text-base font-semibold text-foreground">
                    {sat.inclination != null ? `${sat.inclination.toFixed(2)}°` : "N/A"}
                  </div>
                </div>
                <div className="bg-muted/30 p-3 rounded border border-border">
                  <div className="text-[10px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                    Velocity
                  </div>
                  <div className="font-mono text-base font-semibold text-foreground">
                    {sat.velocity != null ? `${sat.velocity.toFixed(2)} km/s` : "N/A"}
                  </div>
                </div>
                <div className="bg-muted/30 p-3 rounded border border-border">
                  <div className="text-[10px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                    Eccentricity
                  </div>
                  <div className="font-mono text-base font-semibold text-foreground">
                    {sat.eccentricity != null ? sat.eccentricity.toFixed(5) : "N/A"}
                  </div>
                </div>
                <div className="bg-muted/30 p-3 rounded border border-border">
                  <div className="text-[10px] font-mono text-muted-foreground mb-1 uppercase tracking-wider">
                    RAAN
                  </div>
                  <div className="font-mono text-base font-semibold text-foreground">
                    {sat.raan != null ? `${sat.raan.toFixed(2)}°` : "N/A"}
                  </div>
                </div>
              </div>

              <div className="mt-5 pt-4 border-t border-border text-[11px] font-mono text-muted-foreground space-y-1">
                <div>Epoch: {sat.epoch ? new Date(sat.epoch).toLocaleString() : "N/A"}</div>
                <div>Last Sync: {sat.lastUpdated ? new Date(sat.lastUpdated).toLocaleString() : "N/A"}</div>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="md:col-span-1">
          <Card className="border-border h-full">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm sm:text-base font-semibold">Risk Assessment</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-center justify-center py-6">
              {sat.riskScore != null ? (
                <>
                  <div className="relative w-36 h-36 flex items-center justify-center mb-5">
                    <svg viewBox="0 0 100 100" className="w-full h-full transform -rotate-90">
                      <circle
                        cx="50"
                        cy="50"
                        r="44"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="7"
                        className="text-muted/40"
                      />
                      <circle
                        cx="50"
                        cy="50"
                        r="44"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="7"
                        strokeDasharray="276.46"
                        strokeDashoffset={276.46 - (276.46 * Math.min(100, Math.max(0, sat.riskScore))) / 100}
                        className={
                          sat.riskCategory === "critical"
                            ? "text-red-500"
                            : sat.riskCategory === "high"
                              ? "text-orange-500"
                              : sat.riskCategory === "medium"
                                ? "text-amber-500"
                                : "text-emerald-500"
                        }
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="text-3xl font-semibold font-mono">{sat.riskScore}</span>
                      <span className="text-[10px] font-mono text-muted-foreground uppercase">
                        Threat Index
                      </span>
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className={`px-3 py-1 text-[11px] font-mono uppercase tracking-wider ${getRiskColor(sat.riskCategory)}`}
                  >
                    <span className="flex items-center gap-1.5">
                      {getRiskIcon(sat.riskCategory)}
                      {sat.riskCategory} Risk
                    </span>
                  </Badge>
                </>
              ) : (
                <div className="text-center py-6 space-y-2 text-muted-foreground text-xs font-mono">
                  <div>Conjunction risk score unavailable (pending SGP4 screening).</div>
                  {sat.orbitCongestion != null && Number.isFinite(sat.orbitCongestion) && (
                    <div className="pt-2 border-t border-border text-foreground">
                      Shell Congestion Index: {sat.orbitCongestion.toFixed(1)} / 100
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Phase 2: Historical TLE Element Ledger & Suspected Anomaly Timeline */}
      <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
        <Card className="border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base font-semibold">TLE Element History</CardTitle>
            <CardDescription className="text-xs">
              Append-only validated orbital element epochs for NORAD #{sat.noradId}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {isLoadingTleHistory ? (
              <Skeleton className="h-32 w-full" />
            ) : isTleHistoryError ? (
              <p className="text-xs text-muted-foreground font-mono">Unable to load TLE history.</p>
            ) : !tleHistory || tleHistory.records.length === 0 ? (
              <p className="text-xs text-muted-foreground font-mono py-4 text-center">
                {tleHistory?.message ?? "Historical data is still accumulating."}
              </p>
            ) : (
              <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                {tleHistory.records.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-2 rounded border border-border bg-muted/20 text-[11px] font-mono flex items-center justify-between gap-2 flex-wrap"
                  >
                    <span>{new Date(entry.epoch).toISOString().replace(".000Z", "Z")}</span>
                    <span className="text-muted-foreground">
                      a={entry.semiMajorAxisKm.toFixed(1)}km · i={entry.inclination.toFixed(2)}° · e=
                      {entry.eccentricity.toFixed(5)}
                    </span>
                    <Badge variant="outline" className="text-[10px]">
                      {entry.sourceGroup}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base font-semibold">
              Suspected Anomaly Timeline
            </CardTitle>
            <CardDescription className="text-xs">
              Deterministic orbital element deltas (unconfirmed until operator verification)
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {isLoadingAnomalies ? (
              <Skeleton className="h-32 w-full" />
            ) : isAnomaliesError ? (
              <p className="text-xs text-muted-foreground font-mono">Unable to load anomaly events.</p>
            ) : !anomalyHistory || anomalyHistory.records.length === 0 ? (
              <p className="text-xs text-muted-foreground font-mono py-4 text-center">
                No suspected orbital anomalies recorded for this object.
              </p>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {anomalyHistory.records.map((evt) => (
                  <div
                    key={evt.id}
                    className="p-2.5 rounded border border-border bg-muted/20 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="font-semibold">{evt.anomalyType}</span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline" className="text-[10px] uppercase">
                          {evt.verificationStatus}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] uppercase">
                          {evt.severity}
                        </Badge>
                      </div>
                    </div>
                    <p className="text-[11px] text-muted-foreground">{evt.explanation}</p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

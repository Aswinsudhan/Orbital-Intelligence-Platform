import { useParams, Link } from "wouter";
import { useGetSatellite, getGetSatelliteQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronLeft, AlertTriangle, ShieldCheck, AlertOctagon, Info } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function SatelliteDetail() {
  const { id } = useParams();
  const satId = parseInt(id || "0", 10);

  const { data: sat, isLoading } = useGetSatellite(satId, {
    query: {
      enabled: !!satId,
      queryKey: getGetSatelliteQueryKey(satId),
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
                <div className="text-center py-8 text-muted-foreground text-xs font-mono">
                  Risk score not yet calculated
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

import { useState } from "react";
import { useListCollisions, getListCollisionsQueryKey, ListCollisionsRiskLevel } from "@workspace/api-client-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AlertOctagon, AlertTriangle, Activity, RotateCcw } from "lucide-react";

export default function Collisions() {
  const [riskLevel, setRiskLevel] = useState<string>("all");
  const limit = 50;

  const queryParams = {
    riskLevel: riskLevel !== "all" ? (riskLevel as ListCollisionsRiskLevel) : undefined,
    limit,
  };

  const { data, isLoading, isError, refetch } = useListCollisions(queryParams, {
    query: {
      queryKey: getListCollisionsQueryKey(queryParams),
    },
  });

  const events = Array.isArray(data?.data) ? data.data : [];

  const getRiskColor = (cat?: string) => {
    switch (cat?.toLowerCase()) {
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

  return (
    <div className="space-y-5 w-full max-w-full">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Close Approach Screening</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Conjunction Data Messages (CDM) and predicted orbital close approaches
          </p>
        </div>

        <div className="w-full sm:w-[200px]">
          <Select value={riskLevel} onValueChange={setRiskLevel}>
            <SelectTrigger className="h-9">
              <SelectValue placeholder="Risk Level" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Severities</SelectItem>
              <SelectItem value="critical">Critical</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="low">Low</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {!isLoading && !isError && data && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Card className="border-border">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider">
                  Monitored Events
                </p>
                <h3 className="text-2xl font-semibold mt-1 font-mono">{data.total ?? 0}</h3>
              </div>
              <Activity className="w-5 h-5 text-muted-foreground" />
            </CardContent>
          </Card>
          <Card className="border-border">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-mono text-orange-400 uppercase tracking-wider">
                  High Risk
                </p>
                <h3 className="text-2xl font-semibold mt-1 text-orange-400 font-mono">
                  {data.highRiskCount ?? 0}
                </h3>
              </div>
              <AlertTriangle className="w-5 h-5 text-orange-400" />
            </CardContent>
          </Card>
          <Card className="border-border">
            <CardContent className="p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-mono text-red-400 uppercase tracking-wider">
                  Critical Warnings
                </p>
                <h3 className="text-2xl font-semibold mt-1 text-red-400 font-mono">
                  {data.criticalCount ?? 0}
                </h3>
              </div>
              <AlertOctagon className="w-5 h-5 text-red-400" />
            </CardContent>
          </Card>
        </div>
      )}

      {isError && (
        <Card className="p-6 border-border text-center space-y-3">
          <p className="text-sm text-muted-foreground">Unable to load conjunction screening records.</p>
          <Button size="sm" variant="outline" onClick={() => refetch()} className="gap-1.5">
            <RotateCcw className="w-3.5 h-3.5" />
            Retry
          </Button>
        </Card>
      )}

      {/* Mobile View */}
      {!isError && (
        <div className="md:hidden space-y-2.5">
          {isLoading ? (
            Array(5)
              .fill(0)
              .map((_, i) => (
                <Card key={i} className="p-4">
                  <Skeleton className="h-5 w-40 mb-2" />
                  <Skeleton className="h-4 w-28 mb-3" />
                  <div className="grid grid-cols-2 gap-2">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-10 w-full" />
                  </div>
                </Card>
              ))
          ) : events.length === 0 ? (
            <div className="text-center py-12 text-sm text-muted-foreground bg-card rounded-md border border-border">
              No close approach events logged.
            </div>
          ) : (
            events.map((event) => (
              <Card key={event.id} className="p-4 border-border">
                <div className="flex justify-between items-start gap-2 mb-2">
                  <div className="min-w-0">
                    <div className="font-medium text-sm text-foreground truncate">
                      {event.object1Name || `NORAD #${event.object1NoradId}`}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">
                      vs {event.object2Name || `NORAD #${event.object2NoradId}`}
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className={`font-mono text-[10px] uppercase shrink-0 ${getRiskColor(event.riskLevel)}`}
                  >
                    {event.riskLevel}
                  </Badge>
                </div>

                <div className="grid grid-cols-2 gap-2 mt-3 pt-2.5 border-t border-border text-xs font-mono">
                  <div className="bg-muted/40 p-2 rounded">
                    <span className="text-[10px] text-muted-foreground uppercase block">Miss Distance</span>
                    <span className="font-semibold text-foreground">
                      {event.missDistanceKm != null ? `${Number(event.missDistanceKm).toFixed(2)} km` : "N/A"}
                    </span>
                  </div>
                  <div className="bg-muted/40 p-2 rounded">
                    <span className="text-[10px] text-muted-foreground uppercase block">Probability</span>
                    <span className="font-semibold text-foreground">
                      {event.probability != null ? Number(event.probability).toExponential(2) : "N/A"}
                    </span>
                  </div>
                  <div className="col-span-2 bg-muted/40 p-2 rounded">
                    <span className="text-[10px] text-muted-foreground uppercase block">Predicted TCA</span>
                    <span className="font-semibold text-foreground">
                      {event.predictedTime ? new Date(event.predictedTime).toLocaleString() : "N/A"}
                    </span>
                  </div>
                </div>
              </Card>
            ))
          )}
        </div>
      )}

      {/* Desktop View */}
      {!isError && (
        <div className="hidden md:block rounded-md border border-border overflow-hidden bg-card">
          <div className="w-full overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30">
                  <TableHead className="text-[11px] font-mono uppercase tracking-wider">Primary Object</TableHead>
                  <TableHead className="text-[11px] font-mono uppercase tracking-wider">Secondary Object</TableHead>
                  <TableHead className="text-[11px] font-mono uppercase tracking-wider">Miss Distance (km)</TableHead>
                  <TableHead className="text-[11px] font-mono uppercase tracking-wider">Probability</TableHead>
                  <TableHead className="text-[11px] font-mono uppercase tracking-wider">Severity</TableHead>
                  <TableHead className="text-right text-[11px] font-mono uppercase tracking-wider">TCA</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array(10)
                    .fill(0)
                    .map((_, i) => (
                      <TableRow key={i}>
                        <TableCell><Skeleton className="h-5 w-32" /></TableCell>
                        <TableCell><Skeleton className="h-5 w-32" /></TableCell>
                        <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                        <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                        <TableCell><Skeleton className="h-6 w-20" /></TableCell>
                        <TableCell className="text-right"><Skeleton className="h-5 w-28 ml-auto" /></TableCell>
                      </TableRow>
                    ))
                ) : events.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="h-24 text-center text-sm text-muted-foreground">
                      No collision risks detected matching criteria.
                    </TableCell>
                  </TableRow>
                ) : (
                  events.map((event) => (
                    <TableRow key={event.id} className="hover:bg-muted/30 transition-colors">
                      <TableCell>
                        <div className="font-medium text-sm text-foreground">{event.object1Name}</div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          NORAD {event.object1NoradId}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-sm text-foreground">{event.object2Name}</div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          NORAD {event.object2NoradId}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-sm font-semibold text-foreground">
                        {event.missDistanceKm != null ? Number(event.missDistanceKm).toFixed(3) : "—"}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {event.probability != null ? Number(event.probability).toExponential(2) : "N/A"}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={`font-mono text-[10px] uppercase ${getRiskColor(event.riskLevel)}`}
                        >
                          {event.riskLevel}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">
                        {event.predictedTime ? new Date(event.predictedTime).toLocaleString() : "N/A"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}

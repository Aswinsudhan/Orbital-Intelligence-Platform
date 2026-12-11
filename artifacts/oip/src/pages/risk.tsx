import { useState } from "react";
import { Link } from "wouter";
import { useListRiskScores, getListRiskScoresQueryKey, ListRiskScoresCategory } from "@workspace/api-client-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ShieldCheck, Info, AlertTriangle, AlertOctagon, RotateCcw } from "lucide-react";

export default function RiskEngine() {
  const [category, setCategory] = useState<string>("all");
  const limit = 50;

  const queryParams = {
    category: category !== "all" ? (category as ListRiskScoresCategory) : undefined,
    limit,
  };

  const { data, isLoading, isError, refetch } = useListRiskScores(queryParams, {
    query: {
      queryKey: getListRiskScoresQueryKey(queryParams),
    },
  });

  const scores = Array.isArray(data) ? data : [];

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

  const getRiskIcon = (cat?: string) => {
    switch (cat?.toLowerCase()) {
      case "low":
        return <ShieldCheck className="w-3 h-3 mr-1 inline-block" />;
      case "medium":
        return <Info className="w-3 h-3 mr-1 inline-block" />;
      case "high":
        return <AlertTriangle className="w-3 h-3 mr-1 inline-block" />;
      case "critical":
        return <AlertOctagon className="w-3 h-3 mr-1 inline-block" />;
      default:
        return null;
    }
  };

  const getBarColor = (numScore: number) => {
    if (numScore > 75) return "bg-red-500";
    if (numScore > 50) return "bg-orange-500";
    if (numScore > 25) return "bg-amber-500";
    return "bg-emerald-500";
  };

  return (
    <div className="space-y-5 w-full max-w-full">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Risk Engine</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            Multi-factor orbital collision and debris hazard assessment
          </p>
        </div>

        <div className="w-full sm:w-[200px]">
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="h-9">
              <SelectValue placeholder="Risk Category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              <SelectItem value="critical">Critical</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="low">Low</SelectItem>
              <SelectItem value="unavailable">Unavailable (Pending SGP4)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {isError && (
        <Card className="p-6 border-border text-center space-y-3">
          <p className="text-sm text-muted-foreground">Unable to load risk assessment scores.</p>
          <Button size="sm" variant="outline" onClick={() => refetch()} className="gap-1.5">
            <RotateCcw className="w-3.5 h-3.5" />
            Retry
          </Button>
        </Card>
      )}

      {/* Mobile Card View */}
      {!isError && (
        <div className="md:hidden space-y-2.5">
          {isLoading ? (
            Array(5)
              .fill(0)
              .map((_, i) => (
                <Card key={i} className="p-4">
                  <div className="flex justify-between items-center mb-2">
                    <Skeleton className="h-5 w-32" />
                    <Skeleton className="h-6 w-14" />
                  </div>
                  <Skeleton className="h-4 w-20 mb-2" />
                  <Skeleton className="h-2 w-full" />
                </Card>
              ))
          ) : scores.length === 0 ? (
            <div className="text-center py-12 text-sm text-muted-foreground bg-card rounded-md border border-border">
              No risk scores found.
            </div>
          ) : (
            scores.map((score) => {
              const hasNumericScore =
                score.score !== null &&
                score.score !== undefined &&
                Number.isFinite(Number(score.score)) &&
                score.category?.toLowerCase() !== "unavailable";
              const rawScore = hasNumericScore ? Number(score.score) : null;
              const numScore = rawScore !== null ? Math.round(rawScore * 10) / 10 : null;
              const isSatellite = (score as { objectType?: string }).objectType === "satellite";
              const congestionIdx =
                score.orbitCongestion !== null &&
                score.orbitCongestion !== undefined &&
                Number.isFinite(Number(score.orbitCongestion))
                  ? Number(score.orbitCongestion)
                  : null;

              return (
                <Card key={score.noradId} className="p-4 border-border">
                  <div className="flex justify-between items-start gap-2 mb-2">
                    <div className="min-w-0">
                      <h3 className="font-medium text-sm text-foreground truncate">
                        {score.name || `Object #${score.noradId}`}
                      </h3>
                      {isSatellite ? (
                        <Link
                          href={`/satellites/${score.noradId}`}
                          className="text-xs font-mono text-primary hover:underline"
                        >
                          NORAD #{score.noradId}
                        </Link>
                      ) : (
                        <p className="text-xs font-mono text-muted-foreground">NORAD #{score.noradId}</p>
                      )}
                    </div>
                    <Badge
                      variant="outline"
                      className={`font-mono text-[10px] uppercase shrink-0 ${getRiskColor(score.category)}`}
                    >
                      {getRiskIcon(score.category)}
                      {score.category || "unknown"}
                    </Badge>
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-border space-y-2">
                    <div className="flex justify-between text-xs font-mono">
                      <span className="text-muted-foreground">Conjunction Risk</span>
                      <span className="font-semibold text-foreground">
                        {numScore !== null ? `${numScore.toFixed(1)} / 100` : "N/A (Pending SGP4)"}
                      </span>
                    </div>
                    {numScore !== null ? (
                      <div className="w-full bg-muted rounded-full h-1.5 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${getBarColor(numScore)}`}
                          style={{ width: `${Math.min(100, Math.max(0, numScore))}%` }}
                        />
                      </div>
                    ) : congestionIdx !== null ? (
                      <div className="flex justify-between text-[11px] font-mono text-muted-foreground">
                        <span>Shell Congestion Index</span>
                        <span>{congestionIdx.toFixed(1)} / 100</span>
                      </div>
                    ) : null}
                    <div className="flex justify-between text-[11px] font-mono text-muted-foreground pt-1">
                      <span>Last Calculated</span>
                      <span>
                        {score.lastCalculated ? new Date(score.lastCalculated).toLocaleString() : "N/A"}
                      </span>
                    </div>
                  </div>
                </Card>
              );
            })
          )}
        </div>
      )}

      {/* Desktop Table View */}
      {!isError && (
        <div className="hidden md:block rounded-md border border-border overflow-hidden bg-card">
          <div className="w-full overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30">
                  <TableHead className="w-[130px] text-[11px] font-mono uppercase tracking-wider">
                    Score (0-100)
                  </TableHead>
                  <TableHead className="w-[120px] text-[11px] font-mono uppercase tracking-wider">
                    NORAD ID
                  </TableHead>
                  <TableHead className="text-[11px] font-mono uppercase tracking-wider">
                    Object Name
                  </TableHead>
                  <TableHead className="text-[11px] font-mono uppercase tracking-wider">
                    Category
                  </TableHead>
                  <TableHead className="text-right text-[11px] font-mono uppercase tracking-wider">
                    Last Calculated
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array(10)
                    .fill(0)
                    .map((_, i) => (
                      <TableRow key={i}>
                        <TableCell><Skeleton className="h-5 w-14" /></TableCell>
                        <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                        <TableCell><Skeleton className="h-5 w-40" /></TableCell>
                        <TableCell><Skeleton className="h-6 w-20" /></TableCell>
                        <TableCell className="text-right"><Skeleton className="h-5 w-28 ml-auto" /></TableCell>
                      </TableRow>
                    ))
                ) : scores.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="h-24 text-center text-sm text-muted-foreground">
                      No risk scores found.
                    </TableCell>
                  </TableRow>
                ) : (
                  scores.map((score) => {
                    const hasNumericScore =
                      score.score !== null &&
                      score.score !== undefined &&
                      Number.isFinite(Number(score.score)) &&
                      score.category?.toLowerCase() !== "unavailable";
                    const rawScore = hasNumericScore ? Number(score.score) : null;
                    const numScore = rawScore !== null ? Math.round(rawScore * 10) / 10 : null;
                    const isSatellite = (score as { objectType?: string }).objectType === "satellite";
                    const congestionIdx =
                      score.orbitCongestion !== null &&
                      score.orbitCongestion !== undefined &&
                      Number.isFinite(Number(score.orbitCongestion))
                        ? Number(score.orbitCongestion)
                        : null;

                    return (
                      <TableRow key={score.noradId} className="hover:bg-muted/30 transition-colors">
                        <TableCell>
                          {numScore !== null ? (
                            <div className="flex items-center gap-2.5">
                              <span className="font-mono font-semibold text-sm text-foreground w-10">
                                {numScore.toFixed(1)}
                              </span>
                              <div className="w-12 bg-muted rounded-full h-1.5 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${getBarColor(numScore)}`}
                                  style={{ width: `${Math.min(100, Math.max(0, numScore))}%` }}
                                />
                              </div>
                            </div>
                          ) : (
                            <div className="font-mono text-xs text-muted-foreground">
                              <span>N/A</span>
                              {congestionIdx !== null && (
                                <span className="block text-[10px]">
                                  Cong: {congestionIdx.toFixed(1)}
                                </span>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-sm">
                          {isSatellite ? (
                            <Link href={`/satellites/${score.noradId}`} className="text-primary hover:underline">
                              {score.noradId}
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">{score.noradId}</span>
                          )}
                        </TableCell>
                        <TableCell className="font-medium text-sm text-foreground">
                          {score.name || `Object #${score.noradId}`}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={`font-mono text-[10px] uppercase ${getRiskColor(score.category)}`}
                          >
                            {getRiskIcon(score.category)}
                            {score.category || "unknown"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs text-muted-foreground">
                          {score.lastCalculated ? new Date(score.lastCalculated).toLocaleString() : "N/A"}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}

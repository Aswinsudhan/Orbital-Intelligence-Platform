import { useState } from "react";
import { useListDebris, getListDebrisQueryKey, ListDebrisType } from "@workspace/api-client-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Search } from "lucide-react";

export default function Debris() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [type, setType] = useState<ListDebrisType>(ListDebrisType.all);

  const limit = 20;

  const queryParams = {
    search: search || undefined,
    type: type !== "all" ? type : undefined,
    page,
    limit,
  };

  const { data, isLoading } = useListDebris(queryParams, {
    query: {
      queryKey: getListDebrisQueryKey(queryParams),
    },
  });

  return (
    <div className="space-y-5 w-full max-w-full">
      <div>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Debris & Rocket Bodies</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
          Non-functional orbital objects, spent stages, and fragmentation debris
        </p>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 bg-card p-3 rounded-md border border-border">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name or NORAD ID..."
            className="pl-9 font-mono text-sm h-9"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-full sm:w-[200px]">
          <Select
            value={type}
            onValueChange={(v) => {
              setType(v as ListDebrisType);
              setPage(1);
            }}
          >
            <SelectTrigger className="h-9">
              <SelectValue placeholder="Type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Classes</SelectItem>
              <SelectItem value="debris">Debris Only</SelectItem>
              <SelectItem value="rocket_body">Rocket Bodies Only</SelectItem>
              <SelectItem value="unknown">Unknown Class Only</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Mobile Cards */}
      <div className="md:hidden space-y-2.5">
        {isLoading ? (
          Array(5)
            .fill(0)
            .map((_, i) => (
              <Card key={i} className="p-4">
                <div className="flex justify-between items-start mb-2">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="h-5 w-16" />
                </div>
                <Skeleton className="h-4 w-24 mb-3" />
                <div className="grid grid-cols-2 gap-2">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              </Card>
            ))
        ) : !data || data.data.length === 0 ? (
          <div className="text-center py-12 text-sm text-muted-foreground bg-card rounded-md border border-border">
            No objects found.
          </div>
        ) : (
          data.data.map((obj) => (
            <Card key={obj.id} className="p-4 border-border">
              <div className="flex justify-between items-start gap-2 mb-1.5">
                <div className="min-w-0">
                  <h3 className="font-medium text-sm text-foreground truncate">{obj.name}</h3>
                  <p className="text-xs font-mono text-muted-foreground">NORAD #{obj.noradId}</p>
                </div>
                <Badge
                  variant="outline"
                  className={`font-mono text-[10px] shrink-0 ${
                    obj.objectType === "DEBRIS"
                      ? "border-amber-500/30 text-amber-400 bg-amber-500/10"
                      : obj.objectType === "UNKNOWN"
                        ? "border-violet-500/30 text-violet-400 bg-violet-500/10"
                        : "border-border text-muted-foreground bg-muted/40"
                  }`}
                >
                  {obj.objectType}
                </Badge>
              </div>

              <div className="grid grid-cols-2 gap-2 mt-3 pt-2.5 border-t border-border text-xs font-mono">
                <div className="bg-muted/40 p-2 rounded">
                  <span className="text-[10px] text-muted-foreground uppercase block">Altitude</span>
                  <span className="font-semibold text-foreground">
                    {obj.altitude != null ? `${obj.altitude.toFixed(1)} km` : "—"}
                  </span>
                </div>
                <div className="bg-muted/40 p-2 rounded">
                  <span className="text-[10px] text-muted-foreground uppercase block">Inclination</span>
                  <span className="font-semibold text-foreground">
                    {obj.inclination != null ? `${obj.inclination.toFixed(2)}°` : "—"}
                  </span>
                </div>
              </div>
            </Card>
          ))
        )}
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block rounded-md border border-border overflow-hidden bg-card">
        <div className="w-full overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                <TableHead className="w-[120px] text-[11px] font-mono uppercase tracking-wider">
                  NORAD ID
                </TableHead>
                <TableHead className="text-[11px] font-mono uppercase tracking-wider">Name</TableHead>
                <TableHead className="text-[11px] font-mono uppercase tracking-wider">Class</TableHead>
                <TableHead className="text-[11px] font-mono uppercase tracking-wider">Altitude (km)</TableHead>
                <TableHead className="text-[11px] font-mono uppercase tracking-wider">Inclination (°)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array(10)
                  .fill(0)
                  .map((_, i) => (
                    <TableRow key={i}>
                      <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-32" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-24" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                    </TableRow>
                  ))
              ) : !data || data.data.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-sm text-muted-foreground">
                    No objects found.
                  </TableCell>
                </TableRow>
              ) : (
                data.data.map((obj) => (
                  <TableRow key={obj.id} className="hover:bg-muted/30 transition-colors">
                    <TableCell className="font-mono text-sm text-foreground">{obj.noradId}</TableCell>
                    <TableCell className="font-medium text-sm text-foreground">{obj.name}</TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={`font-mono text-[10px] ${
                          obj.objectType === "DEBRIS"
                            ? "border-amber-500/30 text-amber-400 bg-amber-500/10"
                            : obj.objectType === "UNKNOWN"
                              ? "border-violet-500/30 text-violet-400 bg-violet-500/10"
                              : "border-border text-muted-foreground"
                        }`}
                      >
                        {obj.objectType}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-sm text-muted-foreground">
                      {obj.altitude != null ? obj.altitude.toFixed(1) : "—"}
                    </TableCell>
                    <TableCell className="font-mono text-sm text-muted-foreground">
                      {obj.inclination != null ? obj.inclination.toFixed(2) : "—"}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {data && data.total > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-xs pt-1">
          <div className="text-muted-foreground font-mono">
            Showing {(page - 1) * limit + 1} to {Math.min(page * limit, data.total)} of{" "}
            {data.total.toLocaleString()} objects
          </div>
          <div className="flex gap-2 w-full sm:w-auto justify-center">
            <Button
              variant="outline"
              size="sm"
              className="flex-1 sm:flex-none px-4"
              disabled={page === 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="flex-1 sm:flex-none px-4"
              disabled={page * limit >= data.total}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

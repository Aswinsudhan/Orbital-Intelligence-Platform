import { useState } from "react";
import { Link } from "wouter";
import {
  useListSatellites,
  getListSatellitesQueryKey,
  ListSatellitesSortBy,
  ListSatellitesSortOrder,
} from "@workspace/api-client-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Search, ArrowUpDown, ChevronRight } from "lucide-react";

export default function Satellites() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [orbitType, setOrbitType] = useState<string>("all");
  const [sortBy, setSortBy] = useState<ListSatellitesSortBy>(ListSatellitesSortBy.noradId);
  const [sortOrder, setSortOrder] = useState<ListSatellitesSortOrder>(ListSatellitesSortOrder.asc);

  const limit = 20;

  const queryParams = {
    search: search || undefined,
    orbitType: orbitType !== "all" ? orbitType : undefined,
    sortBy,
    sortOrder,
    page,
    limit,
  };

  const { data, isLoading } = useListSatellites(queryParams, {
    query: {
      queryKey: getListSatellitesQueryKey(queryParams),
    },
  });

  const toggleSort = (field: ListSatellitesSortBy) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    } else {
      setSortBy(field);
      setSortOrder("asc");
    }
  };

  return (
    <div className="space-y-5 w-full max-w-full">
      <div>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Satellite Catalog</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
          Tracked active spacecraft and operational orbital assets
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
            value={orbitType}
            onValueChange={(v) => {
              setOrbitType(v);
              setPage(1);
            }}
          >
            <SelectTrigger className="h-9">
              <SelectValue placeholder="Orbit Type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Regimes</SelectItem>
              <SelectItem value="LEO">LEO (Low Earth)</SelectItem>
              <SelectItem value="MEO">MEO (Medium Earth)</SelectItem>
              <SelectItem value="GEO">GEO (Geostationary)</SelectItem>
              <SelectItem value="HEO">HEO (High Elliptical)</SelectItem>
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
            No satellites found.
          </div>
        ) : (
          data.data.map((sat) => (
            <Link key={sat.id} href={`/satellites/${sat.id}`} className="block">
              <Card className="hover:border-primary/40 transition-colors p-4 group">
                <div className="flex justify-between items-start gap-2 mb-1.5">
                  <div className="min-w-0">
                    <h3 className="font-medium text-sm text-foreground group-hover:text-primary transition-colors truncate">
                      {sat.name}
                    </h3>
                    <p className="text-xs font-mono text-muted-foreground">NORAD #{sat.noradId}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {sat.orbitType}
                    </Badge>
                    <ChevronRight className="w-4 h-4 text-muted-foreground" />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 mt-3 pt-2.5 border-t border-border text-xs font-mono">
                  <div className="bg-muted/40 p-2 rounded">
                    <span className="text-[10px] text-muted-foreground uppercase block">Altitude</span>
                    <span className="font-semibold text-foreground">
                      {sat.altitude != null ? `${sat.altitude.toFixed(1)} km` : "—"}
                    </span>
                  </div>
                  <div className="bg-muted/40 p-2 rounded">
                    <span className="text-[10px] text-muted-foreground uppercase block">Inclination</span>
                    <span className="font-semibold text-foreground">
                      {sat.inclination != null ? `${sat.inclination.toFixed(2)}°` : "—"}
                    </span>
                  </div>
                </div>
              </Card>
            </Link>
          ))
        )}
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block rounded-md border border-border overflow-hidden bg-card">
        <div className="w-full overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                <TableHead
                  className="w-[120px] cursor-pointer text-[11px] font-mono uppercase tracking-wider hover:text-foreground"
                  onClick={() => toggleSort(ListSatellitesSortBy.noradId)}
                >
                  NORAD ID <ArrowUpDown className="inline h-3 w-3 ml-1" />
                </TableHead>
                <TableHead
                  className="cursor-pointer text-[11px] font-mono uppercase tracking-wider hover:text-foreground"
                  onClick={() => toggleSort(ListSatellitesSortBy.name)}
                >
                  Name <ArrowUpDown className="inline h-3 w-3 ml-1" />
                </TableHead>
                <TableHead className="text-[11px] font-mono uppercase tracking-wider">Regime</TableHead>
                <TableHead
                  className="cursor-pointer text-[11px] font-mono uppercase tracking-wider hover:text-foreground"
                  onClick={() => toggleSort(ListSatellitesSortBy.altitude)}
                >
                  Altitude (km) <ArrowUpDown className="inline h-3 w-3 ml-1" />
                </TableHead>
                <TableHead
                  className="cursor-pointer text-[11px] font-mono uppercase tracking-wider hover:text-foreground"
                  onClick={() => toggleSort(ListSatellitesSortBy.inclination)}
                >
                  Inclination (°) <ArrowUpDown className="inline h-3 w-3 ml-1" />
                </TableHead>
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
                      <TableCell><Skeleton className="h-5 w-12" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-16" /></TableCell>
                    </TableRow>
                  ))
              ) : !data || data.data.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-sm text-muted-foreground">
                    No satellites found.
                  </TableCell>
                </TableRow>
              ) : (
                data.data.map((sat) => (
                  <TableRow key={sat.id} className="hover:bg-muted/30 transition-colors">
                    <TableCell className="font-mono text-primary font-medium">
                      <Link href={`/satellites/${sat.id}`} className="hover:underline">
                        {sat.noradId}
                      </Link>
                    </TableCell>
                    <TableCell className="font-medium text-sm text-foreground">{sat.name}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {sat.orbitType}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-sm text-muted-foreground">
                      {sat.altitude != null ? sat.altitude.toFixed(1) : "—"}
                    </TableCell>
                    <TableCell className="font-mono text-sm text-muted-foreground">
                      {sat.inclination != null ? sat.inclination.toFixed(2) : "—"}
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

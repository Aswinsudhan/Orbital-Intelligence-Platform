import { useHealthCheck } from "@workspace/api-client-react";
import { Globe, Orbit } from "lucide-react";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Link, useLocation } from "wouter";

export function TopNav() {
  const { data: health } = useHealthCheck();
  const [location] = useLocation();

  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-card/60 px-3 sm:px-5 z-30">
      <div className="flex items-center gap-2 sm:gap-3">
        <SidebarTrigger className="min-h-[36px] min-w-[36px] flex items-center justify-center -ml-1 text-muted-foreground hover:text-foreground rounded-md hover:bg-muted transition-colors" />

        <Link href="/" className="md:hidden flex items-center gap-1.5 hover:opacity-85 transition-opacity py-1">
          <Orbit className="w-4 h-4 text-primary" />
          <span className="font-semibold text-sm tracking-tight text-foreground">OIP</span>
        </Link>

        <span className="hidden md:inline-block text-[11px] font-mono text-muted-foreground tracking-wider uppercase">
          TEME / WGS-84 // SGP4 Telemetry
        </span>
      </div>

      <div className="flex items-center gap-2.5">
        {location !== "/live-orbital-view" && (
          <Link
            href="/live-orbital-view"
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-border bg-background hover:bg-muted text-foreground text-xs font-mono transition-colors"
          >
            <Globe className="w-3.5 h-3.5 text-primary" />
            <span>3D View</span>
          </Link>
        )}

        <div className="flex items-center gap-2 text-xs font-mono bg-background border border-border px-2.5 py-1 rounded text-muted-foreground">
          <span className="inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500" />
          <span className="hidden xs:inline text-[11px]">API</span>
          <span className="text-foreground font-medium text-[11px] uppercase">
            {health?.status || "OK"}
          </span>
        </div>
      </div>
    </header>
  );
}

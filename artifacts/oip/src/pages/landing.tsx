import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { ArrowRight, Orbit } from "lucide-react";

const CAPABILITIES = [
  {
    index: "01",
    code: "EPHEMERIS",
    title: "Catalog & SGP4 Propagation",
    desc: "Ingests NORAD Two-Line Element sets from CelesTrak GP feeds and propagates state vectors across LEO, MEO, GEO, and HEO regimes.",
  },
  {
    index: "02",
    code: "SCREENING",
    title: "Risk & Conjunction Assessment",
    desc: "Scores active spacecraft against local debris shell density, orbital congestion, close-approach frequency, and miss-distance thresholds.",
  },
  {
    index: "03",
    code: "DENSITY",
    title: "Congestion & Shell Analytics",
    desc: "Aggregates spatial distribution across 200 km altitude bands and inclination planes with multi-horizon congestion projections.",
  },
];

const TELEMETRY_SPECS = [
  { label: "Data Feed", value: "CelesTrak GP / TLE" },
  { label: "Propagator", value: "SGP4 / SDP4 Analytical" },
  { label: "Reference Frame", value: "TEME -> WGS-84" },
  { label: "Tracked Classes", value: "Active, Debris, R/B" },
  { label: "Regimes", value: "LEO · MEO · GEO · HEO" },
];

export default function Landing() {
  return (
    <div className="min-h-[100dvh] bg-background text-foreground flex flex-col justify-between">
      {/* Top engineering bar */}
      <header className="border-b border-border bg-card/40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded border border-primary/40 bg-primary/10 flex items-center justify-center text-primary">
              <Orbit className="w-4 h-4" />
            </div>
            <span className="font-semibold text-sm tracking-tight">OIP</span>
            <span className="hidden sm:inline text-xs font-mono text-muted-foreground border-l border-border pl-2.5">
              Orbital Intelligence Platform
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono text-muted-foreground">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500" />
            <span>TELEMETRY READY</span>
          </div>
        </div>
      </header>

      {/* Main workstation hero */}
      <main className="flex-1 flex items-center">
        <div className="max-w-6xl mx-auto w-full px-4 sm:px-6 py-12 sm:py-16 space-y-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
            <div className="lg:col-span-7 space-y-6">
              <div className="text-xs font-mono uppercase tracking-widest text-primary">
                Space Domain Awareness // Ground Console
              </div>

              <h1 className="text-3xl sm:text-5xl font-semibold tracking-tight text-foreground leading-[1.12]">
                Orbital Intelligence Platform
              </h1>

              <p className="text-sm sm:text-base text-muted-foreground max-w-xl leading-relaxed">
                Operational tracking for active satellites, fragmentation debris, and spent rocket
                bodies. Compute orbital state vectors, screen conjunction risk, and analyze shell
                congestion from live Two-Line Element feeds.
              </p>

              <div className="pt-2">
                <Button asChild size="lg" className="h-11 px-6 text-sm font-medium gap-2">
                  <Link href="/dashboard">
                    <span>Launch Mission Control</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                </Button>
              </div>
            </div>

            {/* Technical Spec Table */}
            <div className="lg:col-span-5">
              <div className="rounded-md border border-border bg-card overflow-hidden">
                <div className="px-4 py-2.5 border-b border-border bg-muted/30 flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
                    System Specification
                  </span>
                  <span className="text-[11px] font-mono text-muted-foreground">v2.0</span>
                </div>
                <div className="divide-y divide-border">
                  {TELEMETRY_SPECS.map((spec) => (
                    <div
                      key={spec.label}
                      className="px-4 py-2.5 flex items-center justify-between gap-4 text-xs"
                    >
                      <span className="text-muted-foreground">{spec.label}</span>
                      <span className="font-mono text-foreground text-right">{spec.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* 3-Column Technical Capabilities */}
          <div className="grid grid-cols-1 md:grid-cols-3 border border-border rounded-md bg-card divide-y md:divide-y-0 md:divide-x divide-border">
            {CAPABILITIES.map((item) => (
              <div key={item.index} className="p-5 sm:p-6 space-y-2.5">
                <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground">
                  <span>{item.index}</span>
                  <span>{item.code}</span>
                </div>
                <h2 className="text-sm sm:text-base font-semibold text-foreground">{item.title}</h2>
                <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t border-border py-4">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground">
          <span>OIP // SPACE SITUATIONAL AWARENESS</span>
          <span>SOURCE: CELESTRAK NORAD GP CATALOG</span>
        </div>
      </footer>
    </div>
  );
}

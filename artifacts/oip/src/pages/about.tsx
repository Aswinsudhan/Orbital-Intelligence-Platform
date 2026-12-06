import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Shield, Database, Activity, Cpu } from "lucide-react";

export default function About() {
  return (
    <div className="space-y-6 max-w-4xl mx-auto py-2 sm:py-4 w-full">
      <div>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight mb-1.5">About OIP</h1>
        <p className="text-sm text-muted-foreground leading-relaxed">
          The Orbital Intelligence Platform is a ground-station interface for tracking active
          satellites, orbital debris, and screening conjunction hazards in Earth orbit.
        </p>
      </div>

      <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
        <Card className="border-border">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
              <Database className="w-4 h-4 text-primary" />
              Data Sources
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs sm:text-sm text-muted-foreground space-y-2 leading-relaxed">
            <p>
              OIP ingests Two-Line Element (TLE) sets from <strong>CelesTrak</strong> GP feeds,
              covering active payloads, rocket bodies, and fragmentation debris.
            </p>
            <p>
              Catalog updates can be triggered manually or scheduled periodically through the Admin
              control panel.
            </p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
              <Shield className="w-4 h-4 text-primary" />
              Risk Engine
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs sm:text-sm text-muted-foreground space-y-2 leading-relaxed">
            <p>
              The Risk Engine scores cataloged objects on a 0–100 threat index using altitude-shell
              debris proximity, orbital regime congestion, catalog age, and close-approach density.
            </p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
              <Activity className="w-4 h-4 text-primary" />
              Orbital Analytics
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs sm:text-sm text-muted-foreground space-y-2 leading-relaxed">
            <p>
              Maps spatial density across 200 km altitude bands and orbital regimes (LEO, MEO, GEO,
              HEO) alongside multi-horizon congestion projections.
            </p>
          </CardContent>
        </Card>

        <Card className="border-border">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm sm:text-base font-semibold">
              <Cpu className="w-4 h-4 text-primary" />
              Architecture
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs sm:text-sm text-muted-foreground space-y-2 leading-relaxed">
            <p>
              Built with React, CesiumJS 3D globe rendering, SGP4 analytical propagation
              (<code className="font-mono text-xs">satellite.js</code>), Express API, and PostgreSQL.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

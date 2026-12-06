import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AlertCircle } from "lucide-react";

export default function NotFound() {
  return (
    <div className="min-h-[60vh] w-full flex items-center justify-center p-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardContent className="pt-6 space-y-4">
          <div className="flex items-center gap-3">
            <AlertCircle className="h-6 w-6 text-destructive shrink-0" />
            <div>
              <p className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">HTTP 404</p>
              <h1 className="text-lg font-semibold text-foreground">Route Not Found</h1>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            The requested telemetry view does not exist or has moved.
          </p>
          <Button asChild size="sm" variant="outline">
            <Link href="/dashboard">Return to Dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

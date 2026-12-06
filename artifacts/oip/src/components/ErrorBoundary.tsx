import React from "react";
import { AlertTriangle, RotateCcw, Home } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[60vh] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-md border border-border bg-card p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md bg-destructive/10 border border-destructive/30 flex items-center justify-center text-destructive shrink-0">
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-foreground">View Rendering Error</h2>
                <p className="text-xs text-muted-foreground font-mono">MODULE_FAULT // RECOVERABLE</p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground font-mono bg-muted/40 border border-border rounded p-3 break-words">
              {this.state.error?.message || "An unexpected rendering error occurred."}
            </p>
            <div className="flex items-center gap-2 pt-1">
              <Button
                size="sm"
                variant="outline"
                onClick={() => this.setState({ hasError: false, error: null })}
                className="gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Retry View
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  window.location.href = "/dashboard";
                }}
                className="gap-1.5"
              >
                <Home className="w-3.5 h-3.5" />
                Mission Dashboard
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

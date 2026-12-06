import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  Satellite,
  Globe,
  Trash2,
  Menu,
} from "lucide-react";
import { useSidebar } from "@/components/ui/sidebar";

export function MobileBottomNav() {
  const [location] = useLocation();
  const { setOpenMobile } = useSidebar();

  const isLiveActive = location === "/live-orbital-view";
  const isDashboardActive = location === "/dashboard";
  const isSatellitesActive = location === "/satellites" || location.startsWith("/satellites/");
  const isDebrisActive = location === "/debris";

  return (
    <nav
      aria-label="Mobile Navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-sidebar/95 backdrop-blur-md border-t border-border pb-[env(safe-area-inset-bottom,0px)]"
    >
      <div className="flex items-center justify-around h-14 px-1">
        <Link
          href="/dashboard"
          className={`flex flex-col items-center justify-center flex-1 h-full min-h-[44px] transition-colors ${
            isDashboardActive ? "text-primary font-medium" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <LayoutDashboard className="w-4 h-4" />
          <span className="text-[10px] mt-1">Dashboard</span>
        </Link>

        <Link
          href="/satellites"
          className={`flex flex-col items-center justify-center flex-1 h-full min-h-[44px] transition-colors ${
            isSatellitesActive ? "text-primary font-medium" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Satellite className="w-4 h-4" />
          <span className="text-[10px] mt-1">Catalog</span>
        </Link>

        <Link
          href="/live-orbital-view"
          className={`flex flex-col items-center justify-center flex-1 h-full min-h-[44px] transition-colors ${
            isLiveActive ? "text-primary font-medium" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Globe className="w-4 h-4" />
          <span className="text-[10px] mt-1">3D View</span>
        </Link>

        <Link
          href="/debris"
          className={`flex flex-col items-center justify-center flex-1 h-full min-h-[44px] transition-colors ${
            isDebrisActive ? "text-primary font-medium" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Trash2 className="w-4 h-4" />
          <span className="text-[10px] mt-1">Debris</span>
        </Link>

        <button
          type="button"
          onClick={() => setOpenMobile(true)}
          className="flex flex-col items-center justify-center flex-1 h-full min-h-[44px] text-muted-foreground hover:text-foreground transition-colors"
          aria-label="Open menu"
        >
          <Menu className="w-4 h-4" />
          <span className="text-[10px] mt-1">More</span>
        </button>
      </div>
    </nav>
  );
}

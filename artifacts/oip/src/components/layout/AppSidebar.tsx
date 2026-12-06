import { Link, useLocation } from "wouter";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Orbit,
  LayoutDashboard,
  Satellite,
  Globe,
  Trash2,
  LineChart,
  TrendingUp,
  AlertTriangle,
  ShieldAlert,
  Settings,
  Info,
  Flame,
  X,
} from "lucide-react";

export function AppSidebar() {
  const [location] = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();

  const navGroups = [
    {
      label: "Operations",
      items: [
        { title: "Dashboard", url: "/dashboard", icon: LayoutDashboard },
        { title: "Live Orbital View", url: "/live-orbital-view", icon: Globe, tag: "3D" },
        { title: "Satellites", url: "/satellites", icon: Satellite },
        { title: "Debris", url: "/debris", icon: Trash2 },
        { title: "Launches", url: "/launches", icon: Flame },
      ],
    },
    {
      label: "Analysis & Screening",
      items: [
        { title: "Analytics", url: "/analytics", icon: LineChart },
        { title: "Forecast", url: "/analytics/forecast", icon: TrendingUp },
        { title: "Risk Engine", url: "/risk", icon: ShieldAlert },
        { title: "Collisions", url: "/collisions", icon: AlertTriangle },
      ],
    },
    {
      label: "System",
      items: [
        { title: "Admin", url: "/admin", icon: Settings },
        { title: "About", url: "/about", icon: Info },
      ],
    },
  ];

  const handleNavClick = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  return (
    <Sidebar variant="inset" className="border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      <SidebarHeader className="border-b border-sidebar-border py-3 px-4 flex flex-row items-center justify-between">
        <Link
          href="/"
          onClick={handleNavClick}
          className="flex items-center gap-2.5 hover:opacity-85 transition-opacity min-h-[40px]"
        >
          <div className="w-8 h-8 rounded bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
            <Orbit className="w-4 h-4" />
          </div>
          <div className="flex flex-col">
            <span className="font-semibold text-sm tracking-tight leading-none text-foreground">
              OIP Console
            </span>
            <span className="text-[10px] text-muted-foreground font-mono tracking-wider uppercase mt-1">
              SDA / SGP4
            </span>
          </div>
        </Link>

        {isMobile && (
          <button
            type="button"
            onClick={() => setOpenMobile(false)}
            className="md:hidden text-muted-foreground hover:text-foreground p-2 rounded-md hover:bg-muted min-h-[40px] min-w-[40px] flex items-center justify-center transition-colors"
            aria-label="Close menu"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </SidebarHeader>

      <SidebarContent className="px-2 py-2 space-y-2">
        {navGroups.map((group) => (
          <SidebarGroup key={group.label} className="py-1">
            <SidebarGroupLabel className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground px-2.5 py-1.5">
              {group.label}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.5">
                {group.items.map((item) => {
                  const isActive =
                    location === item.url ||
                    (item.url === "/analytics"
                      ? location === "/analytics"
                      : item.url !== "/" && location.startsWith(item.url));
                  return (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton
                        asChild
                        isActive={isActive}
                        className="min-h-[38px] px-2.5 rounded-md text-sm transition-colors"
                      >
                        <Link
                          href={item.url}
                          onClick={handleNavClick}
                          className={`flex items-center gap-2.5 w-full border-l-2 ${
                            isActive
                              ? "font-medium text-foreground bg-muted/80 border-primary"
                              : "text-muted-foreground hover:text-foreground hover:bg-muted/40 border-transparent"
                          }`}
                        >
                          <item.icon className={`w-4 h-4 shrink-0 ${isActive ? "text-primary" : "text-muted-foreground"}`} />
                          <span className="flex-1 truncate text-[13px]">{item.title}</span>
                          {item.tag && (
                            <span className="text-[10px] font-mono font-medium uppercase px-1.5 py-0.5 rounded border border-border bg-background text-muted-foreground">
                              {item.tag}
                            </span>
                          )}
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
    </Sidebar>
  );
}

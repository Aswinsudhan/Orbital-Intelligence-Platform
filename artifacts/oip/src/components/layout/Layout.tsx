import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { AppSidebar } from "./AppSidebar";
import { TopNav } from "./TopNav";
import { MobileBottomNav } from "./MobileBottomNav";

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset
        className="flex flex-col min-h-[100dvh] h-[100dvh] overflow-hidden relative w-full max-w-full bg-background"
      >
        <TopNav />

        {/* Main Content Area - with responsive padding and mobile bottom nav clearance */}
        <main className="flex-1 overflow-x-hidden overflow-y-auto p-4 sm:p-5 md:p-6 pb-20 md:pb-6 relative z-10 w-full max-w-full">
          {children}
        </main>

        {/* Mobile Bottom Navigation Bar (md:hidden) */}
        <MobileBottomNav />
      </SidebarInset>
    </SidebarProvider>
  );
}

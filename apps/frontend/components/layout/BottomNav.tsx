'use client';

import { usePathname } from 'next/navigation';
import Link from 'next/link';
import {
  LayoutDashboard,
  Package,
  Sparkles,
  TrendingUp,
  Plus,
  Bed,
  CalendarDays,
  Users,
  MessagesSquare,
  type LucideIcon,
} from 'lucide-react';
import { useRole } from '@/hooks/useRole';
import { useChatAvailability, useChatUnreadTotal } from '@/hooks/useChatShell';
import { cn } from '@/lib/utils';

const ownerTabs = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/finance', label: 'Sales', icon: TrendingUp },
  { href: '/inventory?action=add', label: 'Add', icon: Plus, isFab: true },
  { href: '/inventory', label: 'Inventory', icon: Package },
  { href: '/assistant', label: 'Assistant', icon: Sparkles },
];

const staffTabs = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/transactions', label: 'Sales', icon: TrendingUp },
  { href: '/inventory?action=add', label: 'Add', icon: Plus, isFab: true },
  { href: '/inventory', label: 'Inventory', icon: Package },
  { href: '/assistant', label: 'Assistant', icon: Sparkles },
];

const guestHouseOwnerTabs = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/rooms', label: 'Rooms', icon: Bed },
  { href: '/bookings/new', label: 'Booking', icon: Plus, isFab: true },
  { href: '/bookings', label: 'Bookings', icon: CalendarDays },
  { href: '/guests', label: 'Guests', icon: Users },
];

const guestHouseStaffTabs = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/rooms', label: 'Rooms', icon: Bed },
  { href: '/bookings/new', label: 'Booking', icon: Plus, isFab: true },
  { href: '/bookings', label: 'Bookings', icon: CalendarDays },
  { href: '/guests', label: 'Guests', icon: Users },
];

const restaurantTabs = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/table-orders', label: 'Orders', icon: CalendarDays },
  { href: '/table-orders/new', label: 'New', icon: Plus, isFab: true },
  { href: '/inventory', label: 'Menu', icon: Package },
  { href: '/finance', label: 'Sales', icon: TrendingUp },
];

const schoolTabs = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/school-classes', label: 'Classes', icon: Users },
  { href: '/students/new', label: 'Student', icon: Plus, isFab: true },
  { href: '/school-fees', label: 'Fees', icon: TrendingUp },
  { href: '/students', label: 'Students', icon: Users },
];

const ispTabs = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/inventory', label: 'Hardware', icon: Package },
  { href: '/subscribers?action=add', label: 'New', icon: Plus, isFab: true },
  { href: '/subscribers', label: 'Subscribers', icon: Users },
  { href: '/finance', label: 'Billing', icon: TrendingUp },
];

export default function BottomNav({ className }: { className?: string } = {}) {
  const pathname = usePathname();
  const { isStaff, isGuestHouse, isRestaurant, isSchool, isIsp } = useRole();

  let visibleTabs = isStaff ? staffTabs : ownerTabs;
  if (isGuestHouse) {
    visibleTabs = isStaff ? guestHouseStaffTabs : guestHouseOwnerTabs;
  } else if (isRestaurant) {
    visibleTabs = restaurantTabs;
  } else if (isSchool) {
    visibleTabs = schoolTabs;
  } else if (isIsp) {
    visibleTabs = ispTabs;
  }

  const chatAvailability = useChatAvailability();
  const chatUnread = useChatUnreadTotal(chatAvailability);
  const tabs: Array<{ href: string; label: string; icon: LucideIcon; isFab?: boolean }> = [
    ...visibleTabs,
  ];
  if (chatAvailability?.enabled) {
    tabs.push({ href: '/chat', label: 'Chat', icon: MessagesSquare });
  }

  return (
    <nav
      aria-label="Mobile Navigation"
      className={cn(
        'lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[var(--color-bg-surface)] border-t border-[var(--color-border)] pb-safe shadow-[0_-4px_20px_-10px_rgba(0,0,0,0.05)] rounded-t-3xl pb-4 transition-colors',
        className,
      )}
    >
      <div className="flex items-center justify-around h-20 px-2">
        {tabs.map((tab) => {
          const isActive =
            pathname === tab.href ||
            (tab.href !== '/' && pathname.startsWith(tab.href.split('?')[0]));

          if (tab.isFab) {
            return (
              <Link
                key={tab.label}
                href={tab.href}
                data-walkthrough-href={tab.href.split('?')[0]}
                className="flex flex-col items-center justify-center -mt-6"
              >
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-accent)] shadow-lg shadow-green-200">
                  <tab.icon className="h-7 w-7 text-white" />
                </div>
                <span className="text-[10px] text-[var(--color-text-muted)] font-medium mt-1">
                  {tab.label}
                </span>
              </Link>
            );
          }

          return (
            <Link
              key={tab.href}
              href={tab.href}
              data-walkthrough-href={tab.href.split('?')[0]}
              className="flex flex-col items-center justify-center gap-1 flex-1 h-full pt-2"
            >
              <span className="relative">
                <tab.icon
                  className={`h-6 w-6 ${
                    isActive
                      ? 'text-[var(--color-accent)] fill-[var(--color-accent)]/10'
                      : 'text-[var(--color-text-muted)]'
                  }`}
                />
                {tab.href === '/chat' && chatUnread.unread > 0 && (
                  <span className="absolute -right-2 -top-1 min-w-[16px] rounded-full bg-[var(--color-accent)] px-1 text-center text-[9px] font-bold leading-4 text-white">
                    {chatUnread.unread > 9 ? '9+' : chatUnread.unread}
                  </span>
                )}
              </span>
              <span
                className={`text-[10px] font-medium ${
                  isActive
                    ? 'text-[var(--color-accent)]'
                    : 'text-[var(--color-text-muted)]'
                }`}
              >
                {tab.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

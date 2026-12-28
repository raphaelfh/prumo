/**
 * Sidebar footer: user menu (left, fills) + feedback + theme toggle (right).
 */
import React from 'react';
import {FeedbackButton} from '@/components/feedback/FeedbackButton';
import {ThemeToggle} from './ThemeToggle';
import {UserMenu} from './UserMenu';

/** `onNavigate` runs after the user menu has navigated: the phone drawer closes on it. */
export const SidebarFooter: React.FC<{onNavigate?: () => void}> = ({onNavigate}) => (
  <div className="border-t border-border/40 p-2 flex items-center gap-1">
    <div className="flex-1 min-w-0">
      <UserMenu onNavigate={onNavigate} />
    </div>
    <FeedbackButton />
    <ThemeToggle />
  </div>
);

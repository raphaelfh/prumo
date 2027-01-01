import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {MEMBER_ROLES, type MemberRole} from '@/types/project';

export const ROLES = Object.keys(MEMBER_ROLES) as MemberRole[];

interface RoleSelectProps {
  value: MemberRole;
  label: string;
  onChange: (role: MemberRole) => void;
}

export function RoleSelect({value, label, onChange}: RoleSelectProps) {
  return (
    <Select value={value} onValueChange={(role: MemberRole) => onChange(role)}>
      <SelectTrigger size="sm" className="w-[130px]" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ROLES.map((role) => (
          <SelectItem key={role} value={role}>
            {MEMBER_ROLES[role].label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

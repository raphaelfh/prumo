import { useState, type ComponentProps } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/patterns/IconButton';
import { cn } from '@/lib/utils';
import { isMultiOtherValue } from '@/lib/validations/selectOther';
import {t} from '@/lib/copy';
import type { OptionItem } from '@/lib/extraction/options';

interface MultiSelectWithOtherProps {
  options: OptionItem[];
  value: string[] | { selected: string[]; other_texts: string[] } | null;
  onChange: (val: string[] | { selected: string[]; other_texts: string[] } | null) => void;
  allowOther?: boolean;
  otherLabel?: string | null;
  otherPlaceholder?: string | null;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  size?: ComponentProps<typeof Button>['size'];
}

function splitMultiValue(
  value: MultiSelectWithOtherProps['value'],
): { selected: string[]; others: string[] } {
  if (!value) {
    return { selected: [], others: [] };
  }
  if (Array.isArray(value)) {
    return { selected: value, others: [] };
  }
  if (isMultiOtherValue(value)) {
    return { selected: value.selected || [], others: value.other_texts || [] };
  }
  // Fallback for compatibility
  return { selected: [], others: [] };
}

export function MultiSelectWithOther(props: MultiSelectWithOtherProps) {
    const {
        options,
        value,
        onChange,
        allowOther = false,
        otherLabel,
        otherPlaceholder,
        disabled,
        placeholder,
        className,
        size
    } = props;
    const resolvedOtherLabel = otherLabel ?? t('ui', 'multiSelectOtherLabel');
    const resolvedPlaceholder = placeholder ?? t('ui', 'multiSelectPlaceholder');

  const [open, setOpen] = useState(false);
  // The box that Add just made takes the focus; opened again, none does.
  const [addedIdx, setAddedIdx] = useState<number | null>(null);
  const changeOpen = (next: boolean) => {
    setAddedIdx(null);
    setOpen(next);
  };
  const [internalSelected, setInternalSelected] = useState<string[]>(() => splitMultiValue(value).selected);
  const [internalOthers, setInternalOthers] = useState<string[]>(() => splitMultiValue(value).others);

  // Re-sync the internal mirror when the controlled value changes
  // (adjust-during-render instead of an effect, so "Add other" drafts
  // survive renders that don't touch `value`).
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    const { selected, others } = splitMultiValue(value);
    setInternalSelected(selected);
    setInternalOthers(others);
  }

  const summaryParts = internalSelected.map(
    (code) => options.find((item) => item.value === code)?.label ?? code,
  );
  if (allowOther && internalOthers.length > 0) {
    summaryParts.push(...internalOthers.map((txt) => `${resolvedOtherLabel}: ${txt}`));
  }
  const summary = summaryParts.length > 0 ? summaryParts.join(', ') : '';

  const toggleOption = (opt: string) => {
    const set = new Set(internalSelected);
    if (set.has(opt)) set.delete(opt); else set.add(opt);
    const next = Array.from(set);
    setInternalSelected(next);
      // Always use object format if allowOther is enabled (even without "other" yet)
    onChange(allowOther ? { selected: next, other_texts: internalOthers } : next);
  };

  const addOther = () => {
    setAddedIdx(internalOthers.length);
    setInternalOthers([...internalOthers, '']);
  };

  const updateOther = (idx: number, text: string) => {
    const next = [...internalOthers];
    next[idx] = text;
    setInternalOthers(next);
    onChange({ selected: internalSelected, other_texts: next });
  };

  const removeOther = (idx: number) => {
    const next = internalOthers.filter((_, i) => i !== idx);
    setInternalOthers(next);
    onChange({ selected: internalSelected, other_texts: next });
  };

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button aria-label={props.ariaLabel && `${props.ariaLabel}: ${summary || resolvedPlaceholder}`} variant="outline" size={size} className={cn('w-full justify-between', className)} disabled={disabled}>
            <span className={cn('truncate text-left font-normal', !summary && 'text-muted-foreground')}>{summary || resolvedPlaceholder}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-3">
        <div className="space-y-2">
          <div className="max-h-56 overflow-auto pr-2 space-y-2">
            {options.map((opt) => (
              <label key={opt.value} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={internalSelected.includes(opt.value)}
                  onCheckedChange={() => toggleOption(opt.value)}
                  disabled={disabled}
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>

          {allowOther && (
            <div className="space-y-2 pt-2 border-t">
              <div className="flex items-center justify-between">
                  <Label className="text-xs text-muted-foreground">{resolvedOtherLabel}</Label>
                  <Button type="button" variant="ghost" size="sm" onClick={addOther}
                          disabled={disabled}>{t('ui', 'multiSelectAdd')}</Button>
              </div>
              <div className="space-y-2">
                {internalOthers.map((txt, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                      <Input autoFocus={idx === addedIdx} value={txt} placeholder={otherPlaceholder ?? t('ui', 'multiSelectTypeHere')}
                             onChange={(e) => updateOther(idx, e.target.value)} disabled={disabled}/>
                    <IconButton label={t('ui', 'multiSelectRemoveOther')} onClick={() => removeOther(idx)} disabled={disabled} icon={<X />} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}




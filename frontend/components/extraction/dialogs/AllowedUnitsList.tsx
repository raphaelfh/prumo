/**
 * Component to manage list of alternative units
 *
 * Features:
 * - Add unit via input + button, or by leaving the input with text in it
 * - Common unit suggestions (integrated with UnitEditor)
 * - Remove unit from list
 * - Reorder units (first is default)
 * - Real-time duplicate validation
 * - Visual indicator for default unit (first in list)
 *
 * @component
 */

import {useRef, useState} from 'react';
import {Input} from '@/components/ui/input';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/patterns/IconButton';
import {Badge} from '@/components/ui/badge';
import {ArrowDown, ArrowUp, ChevronDown, GripVertical, Plus, Star, X} from 'lucide-react';
import {useTypedCell} from '@/components/extraction/template-config/useTypedCell';
import {cn} from '@/lib/utils';
import {t} from '@/lib/copy';
import {Popover, PopoverContent, PopoverTrigger,} from '@/components/ui/popover';
import {Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,} from '@/components/ui/command';

interface AllowedUnitsListProps {
  values: string[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
}

// Common units by category (aligned with UnitEditor)
const COMMON_UNITS = {
    'Time': [
        'seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'years'
  ],
    'Weight/Mass': [
        'mg', 'g', 'kg', 'pounds', 'ounces'
  ],
    'Dimension': [
        'mm', 'cm', 'm', 'km', 'inches', 'feet'
  ],
  'Volume': [
      'ml', 'l', 'gallons'
  ],
    'Pressure': [
    'mmHg', 'kPa', 'atm'
  ],
    'Temperature': [
    '°C', '°F', 'K'
  ],
    'Percentage/Score': [
        '%', 'points', 'score', 'scale'
  ],
    'Frequency': [
        'Hz', 'bpm', 'per minute', 'per hour', 'per day'
  ],
    'Other': [
        'units', 'doses', 'cycles', 'episodes'
  ],
};

export function AllowedUnitsList({
  values,
  onChange,
  disabled = false,
}: AllowedUnitsListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [inputValue, setInputValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const handleAdd = (unit?: string) => {
    const trimmed = unit || inputValue.trim();

      // Validations
    if (!trimmed) {
        setError(t('extraction', 'enterUnit'));
      return;
    }

    if (values.includes(trimmed)) {
        setError(t('extraction', 'unitAlreadyAdded'));
      return;
    }

    if (values.length >= 20) {
        setError(t('extraction', 'max20Units'));
      return;
    }

      // Add unit
    onChange([...values, trimmed]);
    setInputValue('');
    setError(null);
  };

  const isTyped = inputValue.trim() !== '';
  const {onBlur} = useTypedCell(isTyped, () => handleAdd());

  const handleRemove = (index: number) => {
    const newValues = values.filter((_, i) => i !== index);
    onChange(newValues);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAdd();
    }
  };

  const handleSelectSuggestion = (unit: string) => {
    handleAdd(unit);
    setOpen(false);
  };

  const handleMoveUp = (index: number) => {
    if (index === 0) return;
    const newValues = [...values];
    [newValues[index - 1], newValues[index]] = [newValues[index], newValues[index - 1]];
    onChange(newValues);
  };

  const handleMoveDown = (index: number) => {
    if (index === values.length - 1) return;
    const newValues = [...values];
    [newValues[index], newValues[index + 1]] = [newValues[index + 1], newValues[index]];
    onChange(newValues);
  };

  return (
    <div className="space-y-3" ref={listRef}>
      {/* Input to add */}
      <div className="flex flex-wrap gap-2">
        <div className="min-w-40 flex-1">
          <Input
            value={inputValue}
            onChange={(e) => {
              setInputValue(e.target.value);
              setError(null);
            }}
            onKeyDown={handleKeyDown}
            // Typed and left: it was meant. The buttons beside it act themselves.
            onBlur={(e) => {
              if (isTyped && !listRef.current?.contains(e.relatedTarget)) onBlur(e);
            }}
            maxLength={50}
            aria-label={t('extraction', 'unitAdd')}
            placeholder={t('extraction', 'placeholderUnits')}
            disabled={disabled}
            className={cn(error && 'border-destructive', 'font-mono')}
          />
          {error && (
            <p className="text-xs text-destructive mt-1">{error}</p>
          )}
        </div>

        <IconButton
          onClick={() => handleAdd()}
          disabled={disabled || !inputValue.trim()}
          variant="outline"
          label={t('extraction', 'unitAdd')}
          icon={<Plus />}
        />

          {/* Suggestions: under the box where the panel is narrow */}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              className="shrink-0"
            >
                {t('extraction', 'suggestionsButton')}
              <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-[250px] p-0" align="end">
            <Command>
              <CommandInput placeholder={t('extraction', 'searchUnit')} />
              {/* CommandList is the scroll box (max-h-[300px] overflow-y-auto).
                  Command itself has no height, so the nine COMMON_UNITS groups
                  rendered as its direct children grew the popover to ~1400px
                  and it escaped the viewport instead of scrolling. */}
              <CommandList>
                <CommandEmpty>{t('extraction', 'noUnitFound')}</CommandEmpty>
                {Object.entries(COMMON_UNITS).map(([category, units]) => (
                  <CommandGroup key={category} heading={category}>
                    {units.map((unit) => (
                      <CommandItem
                        key={unit}
                        onSelect={() => handleSelectSuggestion(unit)}
                        disabled={values.includes(unit)}
                      >
                        <span className="font-mono text-sm">{unit}</span>
                        {values.includes(unit) && (
                          <Badge variant="secondary" className="ml-auto text-xs">
                            {t('extraction', 'unitAdded')}
                          </Badge>
                        )}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>

        {/* Unit list */}
      {values.length > 0 && (
        <div className="rounded-lg border bg-muted/30 p-3">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-medium text-muted-foreground">
                {t('templateConfig', 'unitsCount').replace('{{n}}', String(values.length))}
            </p>
            <p className="text-xs text-muted-foreground">
              <Star className="h-3 w-3 inline mr-1" />
                {t('templateConfig', 'unitsFirstIsDefault')}
            </p>
          </div>
          
          <div className="space-y-1.5 max-h-[250px] overflow-y-auto">
            {values.map((unit, index) => (
              <div
                key={`${unit}-${index}`}
                className={cn(
                  "flex items-center gap-2 rounded-md px-3 py-2 transition-colors border",
                  index === 0 
                    ? "bg-primary/5 border-primary/20" 
                    : "bg-background hover:bg-accent"
                )}
              >
                <GripVertical className="h-4 w-4 text-muted-foreground/40 shrink-0" />
                
                {index === 0 && (
                  <Star className="h-3 w-3 text-primary shrink-0" />
                )}
                
                {/* In the narrow side panel the badge goes under the unit. */}
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={cn(
                    "min-w-0 wrap-anywhere text-sm font-mono",
                    index === 0 && "font-semibold"
                  )}>
                    {unit}
                  </span>
                  {index === 0 && (
                    <Badge variant="default" className="shrink-0 whitespace-nowrap text-xs">
                      {t('templateConfig', 'unitDefaultBadge')}
                    </Badge>
                  )}
                </div>

                  {/* Reorder buttons */}
                <div className="flex shrink-0 gap-0.5">
                  <IconButton
                    size="icon-xs"
                    onClick={() => handleMoveUp(index)}
                    disabled={disabled || index === 0}
                    label={t('extraction', 'unitMoveUp')}
                    icon={<ArrowUp />}
                  />
                  <IconButton
                    size="icon-xs"
                    onClick={() => handleMoveDown(index)}
                    disabled={disabled || index === values.length - 1}
                    label={t('extraction', 'unitMoveDown')}
                    icon={<ArrowDown />}
                  />
                  <IconButton
                    size="icon-xs"
                    className="text-destructive hover:text-destructive"
                    onClick={() => handleRemove(index)}
                    disabled={disabled}
                    label={t('extraction', 'unitRemove')}
                    icon={<X />}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {values.length === 0 && (
        <div className="rounded-lg border border-dashed p-4 text-center">
          <p className="text-sm text-muted-foreground">
              {t('extraction', 'noUnitsConfigured')}
          </p>
          <p className="text-xs text-muted-foreground mt-1">
              {t('extraction', 'unitsEmptyHint')}
          </p>
        </div>
      )}
    </div>
  );
}


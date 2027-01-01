import {useState, type ReactNode} from 'react';
import {Eye, EyeOff} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {t} from '@/lib/copy';

interface PasswordFieldProps {
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    autoComplete: 'current-password' | 'new-password';
    placeholder: string;
    describedBy?: string;
    /** Sits at the right end of the label's line. */
    aside?: ReactNode;
    /** Sits below the field. */
    children?: ReactNode;
}

export function PasswordField({
    id, label, value, onChange, autoComplete, placeholder, describedBy, aside, children,
}: PasswordFieldProps) {
    const [shown, setShown] = useState(false);
    const Icon = shown ? EyeOff : Eye;
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between">
                <Label htmlFor={id}>{label}</Label>
                {aside}
            </div>
            <div className="relative">
                <Input
                    id={id}
                    type={shown ? 'text' : 'password'}
                    placeholder={placeholder}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    required
                    autoComplete={autoComplete}
                    aria-describedby={describedBy}
                    className="pr-11"
                />
                <div className="absolute inset-y-0 right-1.5 flex items-center">
                    <IconButton
                        label={t('auth', shown ? 'hidePassword' : 'showPassword')}
                        icon={<Icon className="h-4 w-4" strokeWidth={1.5}/>}
                        onClick={() => setShown(!shown)}
                    />
                </div>
            </div>
            {children}
        </div>
    );
}

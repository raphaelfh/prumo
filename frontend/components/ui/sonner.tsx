import {useTheme} from "@/contexts/ThemeContext";
import {Toaster as Sonner} from "sonner";
import {COARSE_HIT} from "@/components/ui/touch";

/** On touch, 44px from the corner of the message inwards. The library draws Close 7px out of that corner; its own border is 1px. */
const CLOSE_HIT =
  "[@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:left-1.5 [@media(pointer:coarse)]:after:top-1.5 [@media(pointer:coarse)]:after:size-11";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme } = useTheme();

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      closeButton
      // 24 and 16 are its own defaults. `--total-bar`: the bar of the search strategy, which a message must not cover.
      offset={{ bottom: "calc(24px + var(--total-bar, 0px))" }}
      mobileOffset={{ bottom: "calc(16px + var(--total-bar, 0px))" }}
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: `relative group-[.toast]:bg-primary group-[.toast]:text-primary-foreground ${COARSE_HIT}`,
          // It is placed on the corner by the library: no `relative`.
          closeButton: CLOSE_HIT,
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster,  };

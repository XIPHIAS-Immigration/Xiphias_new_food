import Link from "next/link";
import Image from "next/image";
import { SITE } from "@/lib/site";
import { SearchBox } from "./search-box";
import { CartButton } from "./cart-button";
import { AccountButton } from "./account-button";
import { WishlistButton } from "./wishlist-button";
import { Nav } from "./nav";
import { RegionPicker } from "./region-picker";
import { StorePill } from "./store-pill";
import { MobileMenu } from "./mobile-menu";
import { HeaderAutoHide } from "./header-autohide";

/** Ivory header: logo, search and account tools on top; the shelf menu underneath on desktop. */
export function Header() {
  return (
    <header data-site-header className="sticky top-0 z-40 border-b border-line bg-background/95 backdrop-blur-sm transition-transform duration-300 supports-[backdrop-filter]:bg-background/90 data-[hide=true]:-translate-y-full">
      <HeaderAutoHide />
      <div className="anim-dropin relative z-20 [animation-delay:80ms]">
        <div className="wrap flex flex-wrap items-center gap-x-3 gap-y-2.5 py-2.5 sm:flex-nowrap sm:gap-6 sm:py-3">
          <Link href="/" aria-label="XIPHIAS Superfoods home" className="flex shrink-0 flex-col items-center gap-0.5">
            <Image src="/img/logo_mark.webp" alt="XIPHIAS Superfoods" width={112} height={90} className="h-[44px] w-auto sm:h-[58px]" priority />
            {/* The tagline used to be part of the logo image and was unreadable at header size; it is real text now. */}
            <span className="font-head text-[12px] font-medium italic leading-none tracking-wide text-gold-deep sm:text-[14px]">Superfood for Superlife</span>
          </Link>
          <div className="order-last w-full min-w-0 basis-full sm:order-none sm:w-auto sm:max-w-[640px] sm:basis-auto sm:flex-1">
            <SearchBox />
          </div>
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2.5">
            <RegionPicker />
            <span className="hidden sm:block"><AccountButton /></span>
            <WishlistButton />
            <CartButton />
            <MobileMenu />
          </div>
        </div>
      </div>
      <div className="anim-dropin relative z-10 hidden border-t border-line md:block [animation-delay:160ms]">
        <div className="wrap flex items-center">
          <Nav />
          <div className="ml-auto flex items-center gap-3">
            <StorePill />
          </div>
        </div>
      </div>
    </header>
  );
}

export { SITE };

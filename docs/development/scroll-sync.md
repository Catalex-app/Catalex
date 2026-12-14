# Editor and PDF scroll sync

Each compilation supplies one SyncTeX map. Explicit jumps use the precise
forward and inverse lookups or native SyncTeX. They can follow a displaced
figure back to its source. Short jumps glide for 180 ms. Longer jumps skip
straight to the last two screens and glide from there. Reduced motion skips
the glide.

Live scrolling and minimap drags use an ordered subset of the same map.
Both directions interpolate between the same points, including across page
breaks. This keeps the follower moving in the same direction even when
figures move out of source order. Alignment is approximate, especially in
two-column layouts and where samples are sparse. Without a usable map the
panes share a queue for native lookups. Multi-file LaTeX sync stays muted.

The leading pane sends its position directly to the following pane through
a channel that retains the latest target for mount or resume. Putting every
position in React state would render the workspace at scroll speed. Live
updates move immediately and leave explicit navigation in control.

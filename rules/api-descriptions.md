# API descriptions

Every service that others call has one OpenAPI description, owned where its endpoints live, and every caller takes its types from that description, not from a copy of its own. Keeping both current is part of every change to an endpoint.

- **An endpoint and its description change in the same pull request.** A new endpoint, or a change to what one takes or answers, updates the description and everything generated from it, and the pull request commits them. The owner's README says where its description lives and how to regenerate it.
- **A caller in another repository pins the owner's description and generates its types from the pin.** The pins are in an `api/upstream.json` beside the code that calls, at the repository's root or in a package. What the description leaves out or gets wrong is fixed in the owner's description first, and the caller re-pins. The checks on answers that arrive over the network stay.
- **A changed description is re-pinned.** Once a change to a description merges into the owner's default branch, search the other repositories for `api/upstream.json` files that name it. In each that pins it, move the pin, regenerate as that repository's README says, and fix what the type check finds, in a pull request there. A change that needs a new or changed endpoint in another service lands in the owner first, and the caller re-pins after.

# Builds loom-node for every system a device may be, into loom's priv/, where
# `GET /node/download/:target` serves it from. Pure Go, so cross-compiling
# needs nothing but the Go toolchain. rel/deploy.sh runs this.

VERSION := $(shell git describe --always --dirty 2>/dev/null || echo dev)
OUT     := ../priv/node
TARGETS := darwin-arm64 darwin-amd64 linux-arm64 linux-amd64 windows-arm64 windows-amd64 android-arm64
FLAGS   = -trimpath -ldflags "-s -w -X main.version=$(VERSION) $(if $(findstring android,$@),-checklinkname=0)"
# -checklinkname=0 on Android: pion's network-interface helper there
# (github.com/wlynxg/anet) links to a net internal, which the linker refuses by default.

P2P     := $(filter-out android-%,$(TARGETS))

all: $(TARGETS) $(addprefix p2p-,$(P2P)) $(OUT)/loom-p2p.version

$(TARGETS):
	CGO_ENABLED=0 GOOS=$(word 1,$(subst -, ,$@)) GOARCH=$(word 2,$(subst -, ,$@)) \
		go build $(FLAGS) -o $(OUT)/loom-node-$@ .

# loom-p2p: the device side of a saved P2P tunnel (Loom.Tunnels), copied to a
# device by loom when the tunnel is first switched on; the version file is how
# loom tells a device's copy is current.
p2p-%:
	CGO_ENABLED=0 GOOS=$(word 1,$(subst -, ,$*)) GOARCH=$(word 2,$(subst -, ,$*)) \
		go build -trimpath -ldflags "-s -w -X main.version=$(VERSION)" -o $(OUT)/loom-p2p-$* ./cmd/loom-p2p

$(OUT)/loom-p2p.version: $(addprefix p2p-,$(P2P))
	echo $(VERSION) > $@

test:
	go test ./...

.PHONY: all test $(TARGETS) $(OUT)/loom-p2p.version

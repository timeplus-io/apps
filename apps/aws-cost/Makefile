APP_NAME    ?= aws-cost
OUT         ?= $(APP_NAME).tpapp

NEUTRON_URL ?= http://localhost:8000
TENANT      ?= default

CHECK       := python3 ../../scripts/check_tpapp.py

.PHONY: build install clean

# Built under a temporary name; it becomes $(OUT) only once the package check passes
# (for this app: its mutable streams are declared with `editions: [enterprise]`).
build:
	zip -r -X -FS $(OUT).tmp manifest.yaml ddl/ dashboards/ -x '*.DS_Store'
	$(CHECK) $(OUT).tmp
	mv $(OUT).tmp $(OUT)

install: build
	curl -X POST $(NEUTRON_URL)/$(TENANT)/api/v1beta2/apps/install -F "file=@$(OUT)"

clean:
	rm -f $(OUT)

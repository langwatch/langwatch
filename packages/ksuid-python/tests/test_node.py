"""Tests for Node instance detection from network interface addresses (#10460)."""

import os

import pytest

from langwatch_ksuid import node as node_module
from langwatch_ksuid.instance import InstanceScheme
from langwatch_ksuid.node import Node

ETH0 = "02:42:ac:11:00:02"
SIT0 = "00:00:00:00"  # sit0, gre0, tunl0, ip_vti0
IP6TNL0 = ":".join(["00"] * 16)


@pytest.fixture
def sys_class_net(tmp_path, monkeypatch):
    """Point detection at a fake /sys/class/net; interfaces are read in order."""

    def make(*interfaces: tuple[str, str]) -> None:
        for name, address in interfaces:
            (tmp_path / name).mkdir()
            (tmp_path / name / "address").write_text(address + "\n")
        names = [name for name, _ in interfaces]
        monkeypatch.setattr(node_module, "_SYS_CLASS_NET", str(tmp_path))
        monkeypatch.setattr(node_module.os, "listdir", lambda _path: names)
        monkeypatch.setattr(node_module.platform, "system", lambda: "Linux")
        monkeypatch.setattr(Node, "_get_docker_instance", lambda self: None)

    return make


class TestInterfaceAddresses:
    def test_tunnel_listed_before_ethernet_uses_the_ethernet_mac(self, sys_class_net):
        sys_class_net(("lo", "00:00:00:00:00:00"), ("sit0", SIT0), ("eth0", ETH0))

        instance = Node().instance

        assert instance.scheme == InstanceScheme.MAC_AND_PID
        assert instance.identifier[:6] == bytes.fromhex(ETH0.replace(":", ""))
        assert instance.identifier[6:] == (os.getpid() % 65536).to_bytes(2, "big")

    def test_only_four_byte_tunnels_falls_back_to_random(self, sys_class_net):
        sys_class_net(("gre0", SIT0), ("tunl0", SIT0))

        assert Node().instance.scheme == InstanceScheme.RANDOM

    def test_all_zero_sixteen_byte_address_is_not_used_as_a_mac(self, sys_class_net):
        sys_class_net(("ip6tnl0", IP6TNL0))

        assert Node().instance.scheme == InstanceScheme.RANDOM

    def test_all_zero_six_byte_address_is_skipped(self, sys_class_net):
        sys_class_net(("gretap0", "00:00:00:00:00:00"), ("eth0", ETH0))

        instance = Node().instance

        assert instance.identifier[:6] == bytes.fromhex(ETH0.replace(":", ""))


class TestDetectionNeverBreaksImport:
    def test_windows_with_only_a_short_address_falls_back_to_random(self, monkeypatch):
        class Result:
            stdout = "   Physical Address. . . . . . . . . : 00-00-00-00\n"

        monkeypatch.setattr(Node, "_get_docker_instance", lambda self: None)
        monkeypatch.setattr(node_module.platform, "system", lambda: "Windows")
        monkeypatch.setattr(node_module.subprocess, "run", lambda *a, **k: Result())

        assert Node().instance.scheme == InstanceScheme.RANDOM

    def test_unexpected_os_error_type_falls_back_to_random(self, monkeypatch):
        def listdir(_path):
            raise RuntimeError("sysfs went away")

        monkeypatch.setattr(Node, "_get_docker_instance", lambda self: None)
        monkeypatch.setattr(node_module.platform, "system", lambda: "Linux")
        monkeypatch.setattr(node_module.os, "listdir", listdir)

        assert Node().instance.scheme == InstanceScheme.RANDOM

    def test_windows_tunnel_adapter_all_zero_address_is_skipped(self, monkeypatch):
        ipconfig = (
            "Tunnel adapter isatap:\n"
            "   Physical Address. . . . . . . . . : 00-00-00-00-00-00-00-E0\n"
            "Ethernet adapter Ethernet:\n"
            "   Physical Address. . . . . . . . . : 02-42-AC-11-00-02\n"
        )

        class Result:
            stdout = ipconfig

        monkeypatch.setattr(node_module.subprocess, "run", lambda *a, **k: Result())

        assert Node.__new__(Node)._get_mac_address_windows() == "02:42:AC:11:00:02"

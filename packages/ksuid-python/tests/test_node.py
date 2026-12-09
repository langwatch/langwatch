"""Tests for Node instance detection."""

from unittest.mock import mock_open, patch

from langwatch_ksuid.instance import InstanceScheme
from langwatch_ksuid.node import Node

ADDRESSES = {
    "/sys/class/net/sit0/address": "00:00:00:00\n",
    "/sys/class/net/eth0/address": "02:42:ac:11:00:02\n",
}


def _open(path, *args, **kwargs):
    return mock_open(read_data=ADDRESSES[path])()


class TestMacAddress:
    def test_skips_tunnel_interface_with_short_address(self):
        with (
            patch("os.listdir", return_value=["sit0", "eth0"]),
            patch("os.path.exists", return_value=True),
            patch("builtins.open", side_effect=_open),
        ):
            assert Node._get_mac_address_unix(Node.__new__(Node)) == "02:42:ac:11:00:02"

    def test_short_mac_falls_back_to_random_instance(self):
        with (
            patch.object(Node, "_get_docker_instance", return_value=None),
            patch.object(Node, "_get_mac_address", return_value="00:00:00:00"),
        ):
            assert Node().instance.scheme == InstanceScheme.RANDOM
